import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { nextPatchVersion, planProject, runWrapupProject } from '../lib/wrapup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Un dépôt distant nu, un clone préparé (script ancien) et un second clone pour simuler un collègue. */
function setup(t, { check = 'node -e "process.exit(0)"' } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-wrapup-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '--bare', '-b', 'main', remote);
  const clone = (name) => {
    const dir = path.join(base, name);
    git(base, 'clone', '-q', remote, dir);
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'Test');
    return dir;
  };
  const dir = clone('app');
  git(dir, 'checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'scripts', 'auto-improve'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'auto-improve', 'run.mjs'), '// ancien\n// script\nconsole.log(1);\n');
  fs.writeFileSync(path.join(dir, 'scripts', 'auto-improve', 'config.json'), JSON.stringify({ checks: [{ label: 'contrôle', command: check }] }));
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  return { base, remote, dir, clone, project: { id: 'app', name: 'App', path: dir, branch: 'main', deployType: 'none' } };
}

const ctx = (logs = []) => ({ appendLog: (_id, t) => logs.push(t), setActiveChild: () => {}, shouldStop: () => false });
const choiceFor = (plan, extra = {}) => ({
  commit: true,
  message: 'feat: travail du jour',
  fingerprint: plan.actions.find((a) => a.id === 'commit')?.fingerprint || '',
  deploy: false,
  ...extra,
});

test('fin de journée : une branche jamais poussée est publiée, un dépôt injoignable est signalé', async (t) => {
  const { dir, project } = setup(t);
  git(dir, 'checkout', '-q', '-b', 'nouvelle');
  const branch = { ...project, branch: 'nouvelle' };
  const plan = await planProject(ROOT, branch);
  assert.ok(plan.actions.some((a) => a.id === 'push'), JSON.stringify(plan.notes));
  assert.ok(!plan.notes.some((n) => /injoignable/.test(n)));
  assert.equal((await runWrapupProject(ROOT, branch, choiceFor(plan), 'step', ctx())).outcome, 'terminé');
  assert.equal(git(dir, 'rev-parse', 'origin/nouvelle'), git(dir, 'rev-parse', 'HEAD'));

  git(dir, 'checkout', '-q', '-b', 'autre');
  git(dir, 'remote', 'set-url', 'origin', path.join(dir, 'absent.git'));
  const offline = await planProject(ROOT, { ...project, branch: 'autre' });
  assert.ok(offline.notes.some((n) => /injoignable/.test(n)));
  assert.ok(!offline.actions.some((a) => a.id === 'push'));
});

test('nextPatchVersion', () => {
  assert.equal(nextPatchVersion('1.4.9'), '1.4.10');
  assert.equal(nextPatchVersion(null), '0.1.0');
});

test('fin de journée : script, commit, vérifications et push, dans cet ordre', async (t) => {
  const { dir, project } = setup(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 2;\n');
  fs.writeFileSync(path.join(dir, 'b.js'), 'export const b = 1;\n');
  fs.writeFileSync(path.join(dir, 'c.txt'), 'local\n');
  git(dir, 'add', 'c.txt');
  git(dir, 'commit', '-q', '-m', 'commit en attente');

  const plan = await planProject(ROOT, project);
  assert.deepEqual(plan.actions.map((a) => a.id), ['runner', 'commit', 'checks', 'push']);
  assert.equal(plan.ahead, 1);
  assert.equal(plan.actions.find((a) => a.id === 'commit').files.length, 2);

  const res = await runWrapupProject(ROOT, project, choiceFor(plan), 'step', ctx());
  assert.equal(res.outcome, 'terminé', res.detail);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(git(dir, 'rev-list', '--count', 'origin/main..HEAD'), '0');
  const log = git(dir, 'log', '--format=%s', '-3').split('\n');
  assert.deepEqual(log, ['feat: travail du jour', 'chore(auto-improve): met à jour le script d’amélioration', 'commit en attente']);
  assert.match(fs.readFileSync(path.join(dir, 'scripts', 'auto-improve', 'run.mjs'), 'utf8'), /AIM_BRANCH/);

  const again = await planProject(ROOT, project);
  assert.deepEqual(again.actions, []);
});

test('fin de journée : une vérification en échec bloque le push', async (t) => {
  const { dir, project } = setup(t, { check: 'node -e "process.exit(3)"' });
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 2;\n');
  const plan = await planProject(ROOT, project);
  const res = await runWrapupProject(ROOT, project, choiceFor(plan), 'step', ctx());
  assert.equal(res.outcome, 'échec');
  assert.match(res.detail, /vérification en échec/);
  assert.notEqual(git(dir, 'rev-list', '--count', 'origin/main..HEAD'), '0');
});

test('fin de journée : fichiers changés depuis l’aperçu ou décochés, rien n’est commité', async (t) => {
  const { dir, project } = setup(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 2;\n');
  const plan = await planProject(ROOT, project);
  fs.writeFileSync(path.join(dir, 'nouveau.js'), 'x\n');
  const changed = await runWrapupProject(ROOT, project, choiceFor(plan), 'step', ctx());
  assert.equal(changed.outcome, 'partiel');
  assert.match(git(dir, 'status', '--porcelain'), /a\.js/);

  const plan2 = await planProject(ROOT, project);
  const declined = await runWrapupProject(ROOT, project, choiceFor(plan2, { commit: false }), 'step', ctx());
  assert.equal(declined.outcome, 'partiel');
  assert.match(git(dir, 'status', '--porcelain'), /nouveau\.js/);
});

test('fin de journée : récupère en avance rapide, refuse une branche divergente', async (t) => {
  const { dir, project, clone } = setup(t);
  const other = clone('collegue');
  fs.writeFileSync(path.join(other, 'd.txt'), 'distant\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'distant');
  git(other, 'push', '-q', 'origin', 'main');

  const behind = await planProject(ROOT, project);
  assert.equal(behind.actions[0].id, 'pull');
  const res = await runWrapupProject(ROOT, project, choiceFor(behind), 'step', ctx());
  assert.equal(res.outcome, 'terminé', res.detail);
  assert.ok(fs.existsSync(path.join(dir, 'd.txt')));

  fs.writeFileSync(path.join(other, 'e.txt'), 'distant 2\n');
  git(other, 'pull', '-q', 'origin', 'main');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'distant 2');
  git(other, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'local\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'local');
  const diverged = await planProject(ROOT, project);
  assert.match(diverged.blockers.join(' '), /divergé/);
  assert.ok(!diverged.actions.some((a) => a.id === 'push' || a.id === 'pull'));
});

test('fin de journée : mauvaise branche, rien n’est fait', async (t) => {
  const { dir, project } = setup(t);
  git(dir, 'checkout', '-q', '-b', 'essai');
  const plan = await planProject(ROOT, project);
  assert.equal(plan.actions.length, 0);
  assert.match(plan.blockers[0], /branche « essai »/);
  const res = await runWrapupProject(ROOT, project, choiceFor(plan), 'step', ctx());
  assert.equal(res.outcome, 'échec');
});

test('fin de journée : message de commit avec caractère nul refusé avant indexation', async (t) => {
  const { dir, project } = setup(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 2;\n');
  const plan = await planProject(ROOT, project);
  const res = await runWrapupProject(ROOT, project, choiceFor(plan, { message: 'feat: ko\0suite' }), 'step', ctx());
  assert.equal(res.outcome, 'échec');
  assert.match(res.detail, /caractère nul/i);
  assert.equal(git(dir, 'diff', '--cached', '--name-only'), '');
  assert.match(git(dir, 'status', '--porcelain'), /a\.js/);
});
