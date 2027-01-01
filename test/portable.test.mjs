import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildConfig, cleanEntry, detectStack, onboardProject, protectedToRegex, slugify, updateRunner, upsertProjectEntry } from '../lib/onboard.mjs';
import { ensureWorkBranch } from '../lib/git.mjs';
import { readEnvSummary, writeEnvValues } from '../lib/setup.mjs';
import { expandPath, loadProjects, normalizeProjects } from '../lib/projects.mjs';
import { resolveCommand } from '../lib/exec.mjs';
import { syncRunners } from '../scripts/sync-runners.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-portable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('expandPath gère ~ et les chemins relatifs', () => {
  assert.equal(expandPath('~/code/x', '/base'), path.join(os.homedir(), 'code/x'));
  assert.equal(expandPath('projets/x', path.resolve('/base')), path.resolve('/base', 'projets/x'));
});

test('loadProjects renvoie une liste vide sans projects.json', (t) => {
  assert.deepEqual(loadProjects(path.join(tmpDir(t), 'projects.json')), []);
});

test('normalizeProjects complète et valide les entrées', () => {
  const [p] = normalizeProjects([{ id: 'demo', path: '~/demo' }], '/base');
  assert.equal(p.name, 'demo');
  assert.match(p.color, /^#/);
  assert.equal(p.deployType, 'none');
  assert.equal(p.path, path.join(os.homedir(), 'demo'));
  assert.throws(() => normalizeProjects({}, '/'), /liste/);
  assert.throws(() => normalizeProjects([{ id: '../x', path: '/x' }], '/'), /id/);
  assert.throws(() => normalizeProjects([{ id: 'a', path: '/a' }, { id: 'a', path: '/b' }], '/'), /déjà utilisé/);
  assert.throws(() => normalizeProjects([{ id: 'a' }], '/'), /path/);
});

test('loadProjects signale un JSON invalide', (t) => {
  const file = path.join(tmpDir(t), 'projects.json');
  fs.writeFileSync(file, '[{');
  assert.throws(() => loadProjects(file), /illisible/);
});

test('slugify produit un identifiant valide', () => {
  assert.equal(slugify('LexPol.ch Été'), 'lexpol-ch-ete');
  assert.equal(slugify('***'), 'projet');
});

test('detectStack reconnaît un projet Node et ses scripts', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    dependencies: { react: '1' }, scripts: { test: 'vitest', lint: 'eslint .' },
  }));
  fs.writeFileSync(path.join(dir, 'README.md'), '# x');
  const s = detectStack(dir);
  assert.equal(s.stack, 'Node.js (React)');
  assert.deepEqual(s.checks.map((c) => c.label), ['node --check', 'npm run lint', 'npm test']);
  assert.ok(s.allowedBash.includes('npm test:*'));
  assert.equal(s.contextFile, 'README.md');
});

test('buildConfig fournit tous les champs exigés par le runner', (t) => {
  const config = buildConfig(tmpDir(t), 'Vide');
  for (const key of ['name', 'stack', 'contextFile', 'projectRule', 'protectedText']) assert.equal(typeof config[key], 'string');
  for (const key of ['protected', 'checks', 'allowedBash']) assert.ok(Array.isArray(config[key]));
  for (const re of config.protected) assert.doesNotThrow(() => new RegExp(re));
  assert.equal(config.changelog, false);
});

test('detectStack lance les tests Node d’un projet .NET sans package.json', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-net-web-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, c] of [['App.csproj', '<Project/>'], ['tests/web/ui.test.mjs', "import test from 'node:test';\ntest('x', () => {});\n"], ['tests/e2e/a.test.js', "require('vitest')"]]) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  assert.deepEqual(detectStack(dir).checks, [{ label: 'tests Node (tests/web)', command: 'node --test "tests/web/*.test.*js"' }]);
  assert.equal(spawnSync('node --test "tests/web/*.test.*js"', { cwd: dir, shell: true, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NODE_TEST'))) }).status, 0);
});

test('detectStack suit une redirection @AGENTS.md dans CLAUDE.md', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Guide\n');
  assert.equal(detectStack(dir).contextFile, 'AGENTS.md');
});

test('buildConfig active changelog si scripts/changelog.mjs et public/changelog.json existent', (t) => {
  const dir = tmpDir(t);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'changelog.mjs'), 'export function addEntry() {}\nexport function update() {}\n');
  fs.writeFileSync(path.join(dir, 'public', 'changelog.json'), '[]\n');
  assert.equal(buildConfig(dir, 'AvecChangelog').changelog, true);
});

test('onboardProject prépare un dépôt et l\'inscrit une seule fois', (t) => {
  const base = tmpDir(t);
  const dir = path.join(base, 'Mon Projet');
  fs.mkdirSync(dir);
  if (spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir }).status !== 0) return t.skip('git indisponible');
  const projectsFile = path.join(base, 'projects.json');

  const first = onboardProject({ toolRoot: ROOT, projectsFile, dir });
  assert.equal(first.project.id, 'mon-projet');
  assert.ok(first.added);
  for (const f of ['run.mjs', 'config.json', 'tasks.json']) assert.ok(fs.existsSync(path.join(dir, 'scripts/auto-improve', f)));
  assert.match(fs.readFileSync(path.join(dir, 'scripts/auto-improve/run.mjs'), 'utf8'), /Mon Projet/);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.auto-improve\/$/m);
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(dir, 'scripts/auto-improve/tasks.json'), 'utf8'))));

  const again = onboardProject({ toolRoot: ROOT, projectsFile, dir });
  assert.equal(again.added, false);
  assert.ok(again.files.every(([, status]) => status === 'conservé'));
  assert.equal(loadProjects(projectsFile).length, 1);
});

test('onboardProject refuse un dossier qui n\'est pas un dépôt git', (t) => {
  const dir = tmpDir(t);
  assert.throws(() => onboardProject({ toolRoot: ROOT, projectsFile: path.join(dir, 'p.json'), dir }), /dépôt git|git est introuvable/);
});

test('protectedToRegex convertit des chemins lisibles', () => {
  const [env, dir, file] = protectedToRegex(['.env*', 'migrations/', 'package-lock.json']).map((r) => new RegExp(r));
  assert.ok(env.test('.env') && env.test('.env.local') && !env.test('src/.env'));
  assert.ok(dir.test('migrations/001.sql') && !dir.test('migrations.md'));
  assert.ok(file.test('package-lock.json') && !file.test('package-lock.json.bak'));
});

test('ensureWorkBranch respecte une branche autre que main', async (t) => {
  const dir = tmpDir(t);
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  if (git('init', '-q', '-b', 'develop').status !== 0) return t.skip('git indisponible');
  git('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  assert.equal((await ensureWorkBranch(dir, { branch: 'develop' })).ok, true);
  const wrong = await ensureWorkBranch(dir, { branch: 'main' });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /au lieu de "main"/);
  assert.equal((await ensureWorkBranch(dir, { branch: '--evil' })).ok, false);
});

test('writeEnvValues met à jour .env sans renvoyer les secrets', (t) => {
  const saved = { PORT: process.env.PORT, GH_TOKEN: process.env.GH_TOKEN };
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const dir = tmpDir(t);
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, '# commentaire\nPORT=4100\nAUTRE=garde\n');
  writeEnvValues(envFile, path.join(dir, 'absent'), { PORT: '4200', GH_TOKEN: 'ghp_1234567890abcd' });
  const text = fs.readFileSync(envFile, 'utf8');
  assert.match(text, /^# commentaire$/m);
  assert.match(text, /^PORT=4200$/m);
  assert.match(text, /^AUTRE=garde$/m);
  const summary = readEnvSummary(envFile).values;
  assert.deepEqual(summary.GH_TOKEN, { set: true, hint: '…abcd' });
  assert.equal(JSON.stringify(summary).includes('ghp_'), false);
  writeEnvValues(envFile, '', { GH_TOKEN: '' });
  assert.equal(readEnvSummary(envFile).values.GH_TOKEN.set, false);
  assert.throws(() => writeEnvValues(envFile, '', { PATH: 'x' }), /inconnu/);
  assert.throws(() => writeEnvValues(envFile, '', { PORT: '12\nX=1' }), /invalide/);
});

test('upsertProjectEntry modifie un projet en gardant son chemin', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'projects.json');
  upsertProjectEntry(file, { id: 'a', path: dir, name: 'A', deployType: 'github-workflow', workflow: 'd.yml', deployButton: true });
  const { entry } = upsertProjectEntry(file, { id: 'a', path: '/ailleurs', name: 'B', branch: 'develop', deployType: 'none' }, { update: true });
  assert.equal(entry.path, dir);
  assert.equal(entry.branch, 'develop');
  assert.equal(entry.workflow, undefined);
  assert.equal(entry.deployButton, undefined);
  assert.equal(cleanEntry({ deployType: 'github-workflow', workflow: 'deploy.yml', deployButton: false }).deployButton, false);
  assert.equal(cleanEntry({ deployType: 'github-workflow', workflow: 'deploy.yml', deployButton: 'true' }).deployButton, true);
  assert.throws(() => cleanEntry({ deployButton: 'oui' }), /booléen/);
  assert.throws(() => cleanEntry({ branch: 'a..b' }), /branche/);
  assert.throws(() => cleanEntry({ deployType: 'github-workflow' }), /workflow/);
  assert.throws(() => cleanEntry({ color: 'red' }), /Couleur/);
});

test('resolveCommand : npm sous Windows sans métacaractères livrés à cmd.exe', () => {
  assert.deepEqual(resolveCommand('git', ['status'], 'win32'), ['git', ['status']]);
  assert.deepEqual(resolveCommand('npm', ['test'], 'linux'), ['npm', ['test']]);
  const [cmd, args] = resolveCommand('npm', ['test'], 'win32');
  if (cmd === process.execPath) {
    assert.match(args[0], /npm-cli\.js$/);
    // Sans cmd.exe, un « & » reste un simple argument.
    assert.deepEqual(resolveCommand('npm', ['run', 'a&b'], 'win32')[1].slice(1), ['run', 'a&b']);
  } else {
    assert.equal(cmd, 'cmd.exe');
    assert.throws(() => resolveCommand('npm', ['run', 'a&b'], 'win32'), /Argument refusé/);
  }
});

test('runner : titres de constats normalisés et issues tentées gardées dans l’historique', () => {
  const src = fs.readFileSync(path.join(ROOT, 'templates', 'run.mjs'), 'utf8');
  assert.match(src, /titleKey\(i\.title\) === titleKey\(shownTitle\)/);
  assert.match(src, /startsWith\('issue-'\)/);
});

test('updateRunner préserve les motifs $&, les espaces en bordure et garde l’en-tête sur une seule ligne', (t) => {
  const dir = tmpDir(t);
  updateRunner(ROOT, dir, 'Projet $& $1 $$ $\' $`');
  const dest = path.join(dir, 'scripts', 'auto-improve', 'run.mjs');
  const lines = fs.readFileSync(dest, 'utf8').split(/\r?\n/);
  assert.equal(lines[1], '// Amélioration automatique de Projet $& $1 $$ $\' $` : un sous-agent par exécution, puis un commit sur la branche de travail.');

  updateRunner(ROOT, dir, '  Projet  ');
  const paddedLines = fs.readFileSync(dest, 'utf8').split(/\r?\n/);
  assert.equal(paddedLines[1], '// Amélioration automatique de   Projet   : un sous-agent par exécution, puis un commit sur la branche de travail.');

  updateRunner(ROOT, dir, 'Projet\r\nUn\u2028Deux\u2029Trois');
  const safeLines = fs.readFileSync(dest, 'utf8').split(/\r?\n/);
  assert.equal(safeLines[1], '// Amélioration automatique de Projet Un Deux Trois : un sous-agent par exécution, puis un commit sur la branche de travail.');
  assert.equal(spawnSync(process.execPath, ['--check', dest], { encoding: 'utf8' }).status, 0);
});

test('syncRunners : --check et mise à jour avec un nom contenant $&', (t) => {
  const base = tmpDir(t);
  const projectDir = path.join(base, 'proj');
  const projectsFile = path.join(base, 'projects.json');
  fs.writeFileSync(projectsFile, JSON.stringify([{ id: 'p1', name: 'Projet $& $1 $$', path: projectDir }]));

  updateRunner(ROOT, projectDir, 'Projet $& $1 $$');
  const logs = [];
  const okCheck = syncRunners({ root: ROOT, projectsFile, checkOnly: true, log: (m) => logs.push(m) });
  assert.equal(okCheck.outdated, 0);
  assert.match(logs[0], /^\[ok\]/);

  // Simule un runner déjà installé avec l'ancien remplacement corrompu.
  const dest = path.join(projectDir, 'scripts', 'auto-improve', 'run.mjs');
  const tpl = fs.readFileSync(path.join(ROOT, 'templates', 'run.mjs'), 'utf8');
  fs.writeFileSync(dest, tpl.replace('{{PROJECT_NAME}}', 'Projet $& $1 $$'), 'utf8');

  const diffCheck = syncRunners({ root: ROOT, projectsFile, checkOnly: true, log: () => {} });
  assert.equal(diffCheck.outdated, 1);

  const repaired = syncRunners({ root: ROOT, projectsFile, checkOnly: false, log: () => {} });
  assert.equal(repaired.outdated, 1);
  assert.equal(syncRunners({ root: ROOT, projectsFile, checkOnly: true, log: () => {} }).outdated, 0);
});
