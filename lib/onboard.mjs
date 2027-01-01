// Prépare un projet pour Auto-Improve Master : scripts/auto-improve/{run,config,tasks}, .gitignore et projects.json.
// Utilisé par l'assistant de configuration (interface) et par « npm run add-project ».
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runAsync } from './exec.mjs';
import { BRANCH_RE } from './git.mjs';
import {
  PROJECT_COLORS, PROJECT_ID_RE, expandPath, pickDistinctColor, shouldRebalanceColors, spreadProjectColors,
} from './projects.mjs';

const GIT_READ_ONLY = ['git diff:*', 'git status:*', 'git log:*', 'git ls-files:*', 'git grep:*'];
const DEFAULT_RULE = "Respecte l'architecture et les conventions existantes du projet, n'ajoute aucune dépendance, garde la langue des textes et des commentaires déjà en place.";
const DEFAULT_PROTECTED = ['.env*', '.github/workflows/'];
const AUTO_FILES = ['scripts/auto-improve/run.mjs', 'scripts/auto-improve/config.json', 'scripts/auto-improve/tasks.json'];
/** Champs de projects.json modifiables depuis l'assistant. */
const ENTRY_FIELDS = ['name', 'color', 'branch', 'url', 'deployType', 'deployButton', 'workflow', 'githubRepo', 'ynhAppName', 'ynhPath', 'ynhSshHost', 'ynhRepoUrl', 'ynhBranch'];
const DEPLOY_TYPES = ['none', 'github-workflow', 'yunohost'];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function git(dir, ...args) {
  return spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
}

function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' || process.platform === 'darwin'
    ? norm(a).toLowerCase() === norm(b).toLowerCase()
    : norm(a) === norm(b);
}

/** « Mon Projet.ch » → « mon-projet-ch ». */
export function slugify(name) {
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'projet';
}

/** Chemins lisibles (« .env* », « dist/ », « package-lock.json ») → expressions régulières du runner. */
export function protectedToRegex(paths) {
  return paths.map((raw) => {
    const p = raw.trim().replaceAll('\\', '/').replace(/^\.?\//, '');
    const folder = p.endsWith('/');
    const body = (folder ? p.slice(0, -1) : p)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*');
    return `^${body}${folder ? '/' : (p.includes('*') ? '' : '$')}`;
  });
}

/** Fichiers de workflow GitHub Actions du projet (pour le déploiement). */
export function listWorkflows(dir) {
  try {
    return fs.readdirSync(path.join(dir, '.github', 'workflows')).filter((f) => /\.ya?ml$/i.test(f)).sort();
  } catch {
    return [];
  }
}

/** Devine la pile et les vérifications d'après les fichiers du projet. */
export function detectStack(dir) {
  const has = (f) => fs.existsSync(path.join(dir, f));
  const parts = [];
  const checks = [];
  const add = (label, command) => checks.push(command ? { label, command } : label);

  const pkg = has('package.json') ? readJson(path.join(dir, 'package.json')) : null;
  let desktop = false;
  let rootFiles = [];
  try { rootFiles = fs.readdirSync(dir); } catch { /* dossier illisible */ }
  const subEntries = (rel) => {
    try { return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return []; }
  };

  if (pkg) {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const known = { next: 'Next.js', nuxt: 'Nuxt', react: 'React', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular', express: 'Express', fastify: 'Fastify', typescript: 'TypeScript', electron: 'Electron' };
    const libs = Object.keys(known).filter((d) => deps[d]).map((d) => known[d]);
    if (deps.electron || deps['electron-builder']) desktop = true;
    parts.push(`Node.js${libs.length ? ` (${libs.join(', ')})` : ''}`);
    add({ label: 'node --check', kind: 'js-lint' });
    const scripts = pkg.scripts || {};
    if (scripts.lint) add('npm run lint', 'npm run lint');
    else if (scripts.verif) add('npm run verif', 'npm run verif');
    if (scripts.typecheck) add('npm run typecheck', 'npm run typecheck');
    if (scripts.test && !/no test specified/.test(scripts.test)) add('npm test', 'npm test');
  }
  const composer = has('composer.json') ? readJson(path.join(dir, 'composer.json')) : null;
  if (composer || rootFiles.some((f) => f.endsWith('.php'))) {
    parts.push('PHP');
    add({ label: 'php -l', kind: 'php-lint' });
    if (composer?.scripts?.test) add('composer test', 'composer test');
  }
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py')) {
    parts.push('Python');
    if (has('tests') || has('test')) add('python -m pytest -q', 'python -m pytest -q');
  }
  if (has('Cargo.toml')) { parts.push('Rust'); add('cargo check', 'cargo check'); add('cargo test', 'cargo test'); }
  if (has('src-tauri/Cargo.toml')) { desktop = true; parts.push('Tauri'); }
  if (has('go.mod')) { parts.push('Go'); add('go vet ./...', 'go vet ./...'); add('go test ./...', 'go test ./...'); }

  // Détection .NET / C# (applications bureau WinForms/WPF/MAUI ou console/bibliothèque).
  const hasRootDotnet = rootFiles.some((f) => /\.(csproj|sln|slnx)$/i.test(f));
  const srcDotnetProjects = subEntries('src').filter((e) => e.isDirectory())
    .flatMap((e) => subEntries(path.join('src', e.name)).filter((f) => f.isFile() && /\.csproj$/i.test(f.name)).map((f) => path.join('src', e.name, f.name)));
  const testDotnetDirs = subEntries('tests').filter((e) => e.isDirectory())
    .filter((e) => subEntries(path.join('tests', e.name)).some((f) => f.isFile() && /\.csproj$/i.test(f.name)))
    .map((e) => path.join('tests', e.name));
  if (hasRootDotnet || srcDotnetProjects.length > 0) {
    let dotnetDetail = '';
    for (const rel of srcDotnetProjects) {
      try {
        const xml = fs.readFileSync(path.join(dir, rel), 'utf8');
        if (/<UseWindowsForms>true<\/UseWindowsForms>/i.test(xml)) { desktop = true; dotnetDetail = 'WinForms'; break; }
        if (/<UseWPF>true<\/UseWPF>/i.test(xml)) { desktop = true; dotnetDetail = 'WPF'; break; }
        if (/<UseMaui>true<\/UseMaui>/i.test(xml)) { desktop = true; dotnetDetail = 'MAUI'; break; }
      } catch { /* csproj illisible */ }
    }
    parts.push(`C# / .NET${dotnetDetail ? ` (${dotnetDetail})` : ''}`);
    if (testDotnetDirs.length > 0) {
      const target = testDotnetDirs[0].replaceAll('/', '\\');
      const cmd = process.platform === 'win32'
        ? `if exist "%LOCALAPPDATA%\\Microsoft\\dotnet\\dotnet.exe" ("%LOCALAPPDATA%\\Microsoft\\dotnet\\dotnet.exe" test ${target} --nologo) else (dotnet test ${target} --nologo)`
        : `dotnet test ${testDotnetDirs[0].replaceAll('\\', '/')} --nologo`;
      add('tests .NET', cmd);
    }
  }

  // Tests Node d'une interface web sans package.json : la suite .NET, PHP ou Python ne les lance pas.
  if (!pkg) {
    for (const base of ['tests', 'test']) {
      for (const rel of [base, ...subEntries(base).filter((e) => e.isDirectory()).map((e) => `${base}/${e.name}`)]) {
        const native = subEntries(rel).some((e) => {
          if (!e.isFile() || !/\.test\.m?js$/.test(e.name)) return false;
          try { return /['"]node:test['"]/.test(fs.readFileSync(path.join(dir, rel, e.name), 'utf8')); } catch { return false; }
        });
        if (native && /^[\w./-]+$/.test(rel)) add(`tests Node (${rel})`, `node --test "${rel}/*.test.*js"`);
      }
    }
  }

  // Détection PowerShell / WPF / Pester.
  const hasRootPs1 = rootFiles.some((f) => f.endsWith('.ps1'));
  const hasPesterTests = subEntries('tests').some((e) => e.isFile() && /\.Tests\.ps1$/i.test(e.name))
    || subEntries('tests').filter((e) => e.isDirectory()).some((d) => subEntries(path.join('tests', d.name)).some((f) => f.isFile() && /\.Tests\.ps1$/i.test(f.name)));
  if (hasRootPs1 && !hasRootDotnet && srcDotnetProjects.length === 0) {
    const hasXaml = subEntries('src/ui').some((f) => f.isFile() && /\.xaml$/i.test(f.name));
    if (hasXaml) desktop = true;
    parts.push(`PowerShell${hasXaml ? ' (WPF)' : ''}`);
    if (hasPesterTests) {
      add('Tests Pester', 'pwsh -NoProfile -Command "$r = Invoke-Pester tests -PassThru -Output Minimal; if ($r.FailedCount -gt 0 -or $r.TotalCount -eq 0) { exit 1 }"');
    }
  }

  const rawContext = ['CLAUDE.md', 'AGENTS.md', 'README.md'].find(has) || null;
  let contextFile = rawContext;
  if (rawContext === 'CLAUDE.md') {
    try {
      const m = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8').trim().match(/^@\s*([^\s]+)\s*$/);
      if (m && has(m[1])) contextFile = m[1].replaceAll('\\', '/');
    } catch { /* fichier illisible */ }
  }
  return { stack: parts.join(' + ') || 'à préciser', checks, allowedBash: allowedBashFor(checks), contextFile, desktop };
}

function allowedBashFor(checks) {
  const list = [...GIT_READ_ONLY];
  for (const c of checks) {
    if (c.kind === 'js-lint') list.push('node --check:*');
    else if (c.kind === 'php-lint') list.push('php -l:*');
    else if (c.command) list.push(c.command, `${c.command}:*`);
  }
  return [...new Set(list)];
}

export function buildConfig(dir, name) {
  const { stack, checks, allowedBash, contextFile } = detectStack(dir);
  const changelog = fs.existsSync(path.join(dir, 'scripts', 'changelog.mjs'))
    && (fs.existsSync(path.join(dir, 'public', 'changelog.json')) || fs.existsSync(path.join(dir, 'src', 'changelog.json')));
  return {
    name,
    stack,
    contextFile: contextFile || 'README.md',
    projectRule: DEFAULT_RULE,
    protectedText: DEFAULT_PROTECTED.join(', '),
    protectedPaths: DEFAULT_PROTECTED,
    protected: protectedToRegex(DEFAULT_PROTECTED),
    changelog,
    checks,
    allowedBash,
  };
}

/** Branche proposée : la branche courante, sinon la branche par défaut du dépôt distant, sinon main. */
export function suggestBranch(dir) {
  const head = git(dir, 'symbolic-ref', '--short', '-q', 'HEAD').stdout?.trim();
  if (head && BRANCH_RE.test(head)) return head;
  const remote = git(dir, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD').stdout?.trim().replace(/^origin\//, '');
  return remote && BRANCH_RE.test(remote) ? remote : 'main';
}

export function isGitRepo(dir) {
  const r = git(dir, 'rev-parse', '--show-toplevel');
  if (r.error) throw new Error('git est introuvable : installe-le puis recommence.');
  return r.status === 0 ? path.resolve(r.stdout.trim()) : null;
}

/** État du runner du projet par rapport au modèle : 'absent', 'à jour' ou 'ancien'. */
export function runnerStatus(toolRoot, dir, name) {
  const file = path.join(dir, 'scripts', 'auto-improve', 'run.mjs');
  if (!fs.existsSync(file)) return 'absent';
  const template = fs.readFileSync(path.join(toolRoot, 'templates', 'run.mjs'), 'utf8');
  const current = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  // Le nom du projet n'apparaît qu'en en-tête : on compare le reste.
  const strip = (s) => s.replace(/\r\n/g, '\n').split('\n').slice(2).join('\n');
  return strip(current) === strip(template) ? 'à jour' : 'ancien';
}

const RUNNER_REL = 'scripts/auto-improve/run.mjs';

/**
 * Met un ancien runner au niveau du modèle et commite ce seul fichier, sans intervention.
 * Ne touche à rien si le projet a des modifications en cours, si une passe tourne ou si le script n'est pas le nôtre.
 * Le commit lance les hooks du projet, parfois longs : rien ne bloque le serveur. Lève une erreur si le commit est refusé.
 */
export async function autoUpdateRunner(toolRoot, dir, name, { timeoutMs = 120_000 } = {}) {
  const run = (...args) => runAsync('git', args, dir, { timeoutMs });
  if (runnerStatus(toolRoot, dir, name) !== 'ancien') return false;
  if (fs.existsSync(path.join(dir, '.auto-improve', 'run.lock'))) return false;
  if (!fs.readFileSync(path.join(dir, RUNNER_REL), 'utf8').includes('AIM_RUNNER_V2')) return false;
  if ((await run('ls-files', '--error-unmatch', '--', RUNNER_REL)).status !== 0) return false;
  const status = await run('status', '--porcelain');
  if (status.status !== 0 || status.stdout.trim()) return false;
  updateRunner(toolRoot, dir, name);
  const commit = await run('commit', '--only', '-m', 'chore(auto-improve): met à jour le script d’amélioration', '--', RUNNER_REL);
  if (commit.status !== 0) {
    await run('checkout', '--', RUNNER_REL);
    throw new Error(`commit refusé : ${(commit.stderr || commit.stdout || 'délai dépassé').trim().split('\n')[0]}`);
  }
  return true;
}

/** Insère le nom du projet dans le modèle de runner sans interpréter les motifs « $ » ni casser le commentaire d'en-tête. */
export function renderRunner(template, name) {
  const safeName = String(name ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ');
  return template.replace('{{PROJECT_NAME}}', () => safeName);
}

export function updateRunner(toolRoot, dir, name) {
  const template = renderRunner(fs.readFileSync(path.join(toolRoot, 'templates', 'run.mjs'), 'utf8'), name);
  const file = path.join(dir, 'scripts', 'auto-improve', 'run.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, template, 'utf8');
}

/** Valide et nettoie les réglages de config.json reçus de l'assistant. */
function cleanConfigEdits(edits = {}) {
  const out = {};
  const text = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
  if (edits.stack !== undefined) out.stack = text(edits.stack, 300) || 'à préciser';
  if (edits.projectRule !== undefined) out.projectRule = String(edits.projectRule ?? '').trim().slice(0, 4000) || DEFAULT_RULE;
  if (edits.contextFile !== undefined) {
    const f = text(edits.contextFile, 200).replaceAll('\\', '/');
    if (!f || f.startsWith('/') || f.split('/').includes('..') || /^[a-z]:/i.test(f)) throw new Error('Fichier de contexte : indique un chemin relatif au projet, comme README.md.');
    out.contextFile = f;
  }
  if (edits.checks !== undefined) {
    const { jsLint, phpLint, commands = [] } = edits.checks;
    const checks = [];
    if (jsLint) checks.push({ label: 'node --check', kind: 'js-lint' });
    if (phpLint) checks.push({ label: 'php -l', kind: 'php-lint' });
    for (const raw of commands) {
      const cmd = text(raw, 300);
      if (cmd) checks.push({ label: cmd, command: cmd });
    }
    out.checks = checks;
  }
  if (edits.protectedPaths !== undefined) {
    const paths = edits.protectedPaths.map((p) => text(p, 200)).filter(Boolean);
    if (paths.some((p) => p.split(/[\\/]/).includes('..'))) throw new Error('Fichiers protégés : pas de « .. » dans les chemins.');
    out.protectedPaths = paths;
    out.protected = protectedToRegex(paths);
    out.protectedText = paths.join(', ') || 'aucun';
  }
  return out;
}

export function buildDefaultTasks(toolRoot, dir, config = {}) {
  const isDesktop = detectStack(dir).desktop;
  const desktopFile = path.join(toolRoot, 'templates', 'tasks-desktop.json');
  const templateFile = isDesktop && fs.existsSync(desktopFile)
    ? desktopFile
    : path.join(toolRoot, 'templates', 'tasks.json');
  const base = readJson(templateFile) || [];
  const tasks = base.map((t) => ({ ...t }));
  const hasWorkflows = listWorkflows(dir).length > 0;
  const hasDocker = fs.existsSync(path.join(dir, 'Dockerfile')) || fs.existsSync(path.join(dir, 'docker-compose.yml'));
  if (hasWorkflows || hasDocker) {
    const idx = tasks.findIndex((t) => t.id === 'docs');
    const ciTask = {
      id: 'ci-deploiement',
      area: 'opérations',
      title: 'CI/CD, conteneur et déploiement',
      scope: 'report',
      focus: 'Vérifie les workflows GitHub Actions (.github/workflows/*) et fichiers de build/déploiement (Dockerfile, scripts) : repère étapes manquantes, versions obsolètes, secrets exposés ou risques de déploiement.',
    };
    if (idx >= 0) tasks.splice(idx, 0, ciTask);
    else tasks.push(ciTask);
  }
  const testCmd = (config.checks || []).find((c) => /test/i.test(c.label || '') || /test/i.test(c.command || ''));
  if (testCmd) {
    const testsTask = tasks.find((t) => t.id === 'tests');
    if (testsTask) testsTask.focus += ` Commande de test détectée : ${testCmd.command || testCmd.label}.`;
  }
  return tasks;
}

/**
 * Crée ou complète scripts/auto-improve/ et .gitignore dans le projet.
 * `configEdits` (facultatif) applique les réglages de l'assistant sur config.json.
 * Renvoie [[fichier, état]] avec l'état 'écrit', 'remplacé', 'modifié', 'conservé' ou 'complété'.
 */
export function prepareProjectFiles({ toolRoot, dir, name, branch, configEdits, force = false }) {
  const edits = cleanConfigEdits(configEdits);
  const autoDir = path.join(dir, 'scripts', 'auto-improve');
  const configFile = path.join(autoDir, 'config.json');
  // Un config.json mal formé contient les réglages de l'utilisateur : on le signale, on ne le remplace pas.
  if (!force && fs.existsSync(configFile)) {
    try { JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (err) {
      throw new Error(`scripts/auto-improve/config.json est mal formé, rien n’a été modifié. Corrige-le puis réessaie : ${err.message}`);
    }
  }
  fs.mkdirSync(autoDir, { recursive: true });
  const files = [];

  const runFile = path.join(autoDir, 'run.mjs');
  const runExists = fs.existsSync(runFile);
  if (!runExists || force) updateRunner(toolRoot, dir, name);
  files.push(['scripts/auto-improve/run.mjs', runExists ? (force ? 'remplacé' : 'conservé') : 'écrit']);

  const existing = !force && readJson(configFile);
  // L'assistant ne connaît que les commandes : un libellé, un délai ou une option écrits à la main sont gardés.
  if (edits.checks && Array.isArray(existing?.checks)) {
    edits.checks = edits.checks.map((c) => existing.checks.find((e) => (c.command ? e?.command === c.command : e?.kind === c.kind)) ?? c);
  }
  const config = { ...(existing || buildConfig(dir, name)), ...edits, name };
  if (branch) config.branch = branch;
  if (edits.checks) config.allowedBash = [...new Set([...(config.allowedBash || []), ...allowedBashFor(edits.checks)])];
  for (const key of ['protected', 'checks', 'allowedBash']) if (!Array.isArray(config[key])) config[key] = [];
  const configText = `${JSON.stringify(config, null, 2)}\n`;
  const before = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null;
  if (before !== configText) fs.writeFileSync(configFile, configText, 'utf8');
  files.push(['scripts/auto-improve/config.json', before === null ? 'écrit' : (before === configText ? 'conservé' : 'modifié')]);

  const tasksFile = path.join(autoDir, 'tasks.json');
  const tasksExists = fs.existsSync(tasksFile);
  if (!tasksExists || force) {
    const defaultTasks = buildDefaultTasks(toolRoot, dir, config);
    fs.writeFileSync(tasksFile, `${JSON.stringify(defaultTasks, null, 2)}\n`, 'utf8');
  }
  files.push(['scripts/auto-improve/tasks.json', tasksExists ? (force ? 'remplacé' : 'conservé') : 'écrit']);

  // Les fichiers de travail de l'outil ne doivent jamais être commités.
  const gitignore = path.join(dir, '.gitignore');
  const current = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8') : '';
  if (!current.split(/\r?\n/).some((l) => /^\/?\.auto-improve\/?$/.test(l.trim()))) {
    fs.writeFileSync(gitignore, `${current}${current && !current.endsWith('\n') ? '\n' : ''}.auto-improve/\n`, 'utf8');
    files.push(['.gitignore', 'complété']);
  }
  return { files, config };
}

const commitQueues = new Map();

/** Sérialise les commits d'un même dépôt pour éviter les conflits sur .git/index.lock. */
function withRepoCommitQueue(dir, fn) {
  const key = path.resolve(dir);
  const prev = commitQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.finally(() => {
    if (commitQueues.get(key) === cleanup) commitQueues.delete(key);
  });
  commitQueues.set(key, cleanup);
  return next;
}

/** Commite uniquement les fichiers préparés (les autres modifications du projet ne sont pas touchées). */
export async function commitPreparedFiles(dir, message = 'chore: prépare Auto-Improve Master', { timeoutMs = 120_000 } = {}) {
  return withRepoCommitQueue(dir, async () => {
    const paths = [...AUTO_FILES, '.gitignore'].filter((f) => fs.existsSync(path.join(dir, f)));
    if (!paths.length) return { ok: true, committed: false };
    const run = (...args) => runAsync('git', args, dir, { timeoutMs });
    const add = await run('add', '--', ...paths);
    if (add.status !== 0) return { ok: false, error: (add.stderr || add.stdout).trim() };
    const staged = await run('diff', '--cached', '--name-only', '--', ...paths);
    if (!staged.stdout.trim()) return { ok: true, committed: false };
    // Ne jamais tuer git commit par timeout : sous Windows, cela laisse .git/index.lock en place si un hook pre-commit est lent.
    const commit = await runAsync('git', ['commit', '-m', message, '--', ...paths], dir, { timeoutMs: 0 });
    if (commit.status !== 0) {
      const out = (commit.stderr || commit.stdout || '').trim();
      if (/user\.(name|email)|identity|Please tell me who you are/i.test(out)) {
        return { ok: false, error: 'git ne connaît pas ton nom : lance git config --global user.name "Ton Nom" et git config --global user.email "toi@exemple.com", puis réessaie.' };
      }
      return { ok: false, error: out || 'git commit en échec' };
    }
    return { ok: true, committed: true };
  });
}

function readList(projectsFile) {
  if (!fs.existsSync(projectsFile)) return [];
  const list = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  if (!Array.isArray(list)) throw new Error('projects.json doit contenir une liste de projets.');
  return list;
}

const LOCK_TIMEOUT_MS = 10_000;
const LOCK_RETRY_MS = 10;
const LOCK_SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));

/** Vrai si le programme qui a posé ce verrou n'existe plus. Un verrou encore vide est en train d'être écrit. */
function lockOwnerGone(lockFile) {
  let pid;
  try { pid = Number(fs.readFileSync(lockFile, 'utf8').trim()); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === 'ESRCH';
  }
}

/**
 * Retire le verrou d'un programme disparu, un seul programme à la fois : sans cela, deux d'entre eux le voient mort,
 * le premier pose le sien et le second l'efface. Deux écritures se croisent alors et un projet est perdu.
 */
function releaseDeadLock(lockFile) {
  const guard = `${lockFile}.reprise`;
  try {
    fs.closeSync(fs.openSync(guard, 'wx'));
  } catch {
    // Garde oubliée par un programme coupé au même moment : elle ne sert que quelques millisecondes.
    try { if (Date.now() - fs.statSync(guard).mtimeMs > LOCK_TIMEOUT_MS / 2) fs.rmSync(guard, { force: true }); } catch { /* déjà retirée */ }
    return false;
  }
  try {
    if (!lockOwnerGone(lockFile)) return false;
    removeLock(lockFile);
    return true;
  } finally {
    removeLock(guard);
  }
}

// Windows refuse l'accès (EPERM, EACCES, EBUSY) à un verrou qu'un autre programme est en train d'effacer : il suffit d'attendre.
const LOCK_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

function removeLock(lockFile) {
  for (let tries = 0; ; tries++) {
    try {
      return fs.rmSync(lockFile, { force: true });
    } catch (err) {
      if (!LOCK_BUSY.has(err.code) || tries >= 50) throw err;
      Atomics.wait(LOCK_SLEEP_VIEW, 0, 0, LOCK_RETRY_MS);
    }
  }
}

function withProjectsLock(projectsFile, fn) {
  const lockFile = `${projectsFile}.lock`;
  fs.mkdirSync(path.dirname(projectsFile), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err) {
      if (LOCK_BUSY.has(err.code)) {
        // Dossier réellement interdit en écriture : la vraie erreur est rendue une fois le délai passé.
        if (Date.now() >= deadline) throw err;
        Atomics.wait(LOCK_SLEEP_VIEW, 0, 0, LOCK_RETRY_MS);
        continue;
      }
      if (err.code !== 'EEXIST') throw err;
      // AIM coupé pendant une écriture : son verrou resterait pour toujours et bloquerait chaque ajout de projet.
      if (lockOwnerGone(lockFile) && releaseDeadLock(lockFile)) continue;
      if (Date.now() >= deadline) {
        throw new Error(`Impossible de verrouiller ${path.basename(projectsFile)} (délai dépassé).`);
      }
      Atomics.wait(LOCK_SLEEP_VIEW, 0, 0, LOCK_RETRY_MS);
    }
  }
  try {
    return fn();
  } finally {
    removeLock(lockFile);
  }
}

function writeList(projectsFile, list) {
  fs.mkdirSync(path.dirname(projectsFile), { recursive: true });
  const tmp = `${projectsFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, projectsFile);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Valide les champs d'une entrée de projects.json venant de l'assistant ou de la ligne de commande. */
export function cleanEntry(fields) {
  const out = {};
  for (const key of ENTRY_FIELDS) {
    const v = fields[key];
    if (v === undefined || v === null || v === '') continue;
    if (key === 'deployButton') {
      if (typeof v === 'boolean') out[key] = v;
      else if (v === 'true' || v === 'false') out[key] = v === 'true';
      else throw new Error('Affichage du bouton de déploiement invalide (booléen attendu).');
      continue;
    }
    out[key] = String(v).trim();
  }
  if (out.color && !/^#[0-9a-f]{3,8}$/i.test(out.color)) throw new Error('Couleur invalide (format #38bdf8).');
  if (out.name && out.name.length > 80) throw new Error('Nom trop long (80 caractères au plus).');
  if (out.url) {
    if (out.url.length > 500) throw new Error('URL du projet trop longue (500 caractères au plus).');
    let parsed;
    try { parsed = new URL(out.url); } catch { throw new Error('URL du projet invalide (http:// ou https:// attendu).'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('URL du projet : seules les adresses http et https sont acceptées.');
    out.url = parsed.href;
  }
  for (const key of ['branch', 'ynhBranch']) if (out[key] && !BRANCH_RE.test(out[key])) throw new Error(`Nom de branche invalide : ${out[key]}`);
  if (out.deployType && !DEPLOY_TYPES.includes(out.deployType)) throw new Error('Type de déploiement inconnu.');
  if (out.workflow && !/^[\w.-]+\.ya?ml$/i.test(out.workflow)) throw new Error('Workflow : indique un nom de fichier comme deploy.yml.');
  if (out.githubRepo && !/^[\w.-]+\/[\w.-]+$/.test(out.githubRepo)) throw new Error('Dépôt GitHub : format propriétaire/nom.');
  if (out.ynhAppName && !/^[a-z0-9_-]+$/i.test(out.ynhAppName)) throw new Error('Nom d’app YunoHost : lettres, chiffres, - et _.');
  if (out.ynhSshHost && !/^[a-z0-9_.@-]+$/i.test(out.ynhSshHost)) throw new Error('Hôte SSH invalide.');
  if (out.ynhRepoUrl && !/^https:\/\/[\w.-]+\/[\w./-]+$/.test(out.ynhRepoUrl)) throw new Error('URL du dépôt YunoHost : https://… attendu.');
  if (out.deployType === 'github-workflow' && !out.workflow) throw new Error('Déploiement GitHub Actions : choisis le fichier de workflow.');
  if (out.deployType === 'yunohost' && !out.ynhPath) throw new Error('Déploiement YunoHost : indique le dossier du paquet YunoHost.');
  return out;
}

/**
 * Valide une entrée de projet et les contraintes d'inscription dans projects.json sans rien écrire.
 * Partagé entre l'assistant (/api/setup/project) et upsertProjectEntry.
 */
export function validateProjectEntry(projectsFile, { id, path: projectPath, ...fields }, { update = false } = {}) {
  const list = readList(projectsFile);
  const baseDir = path.dirname(projectsFile);
  const clean = cleanEntry(fields);
  if (update) {
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) throw new Error(`Projet « ${id} » introuvable dans projects.json.`);
    return { list, clean, idx, already: null };
  }
  if (!PROJECT_ID_RE.test(id || '')) throw new Error(`Identifiant invalide : ${id}`);
  const already = list.find((p) => samePath(expandPath(p.path, baseDir), projectPath)) || null;
  if (!already && list.some((p) => p.id === id)) throw new Error(`L'id « ${id} » est déjà utilisé : choisis-en un autre.`);
  return { list, clean, idx: -1, already };
}

/**
 * Ajoute ou met à jour un projet dans projects.json.
 * Avec `id` existant : mise à jour ; sinon ajout (refus si le dossier ou l'id est déjà inscrit).
 */
export function upsertProjectEntry(projectsFile, { id, path: projectPath, ...fields }, { update = false, autoColor = false } = {}) {
  return withProjectsLock(projectsFile, () => {
    const { list, clean, idx, already } = validateProjectEntry(projectsFile, { id, path: projectPath, ...fields }, { update });
    if (update) {
      // Les champs de déploiement vidés dans l'assistant disparaissent.
      const kept = Object.fromEntries(Object.entries(list[idx]).filter(([k]) => !ENTRY_FIELDS.includes(k)));
      list[idx] = { ...kept, ...clean, id, path: list[idx].path };
      writeList(projectsFile, list);
      return { entry: list[idx], added: false, rebalanced: false };
    }
    if (already) return { entry: already, added: false, rebalanced: false };
    const useAutoColor = autoColor || !clean.color;
    const chosenColor = useAutoColor
      ? pickDistinctColor(list.map((p) => p.color || PROJECT_COLORS[0]))
      : clean.color;
    const entry = { id, name: clean.name || id, path: projectPath, deployType: 'none', ...clean, color: chosenColor };
    let nextList = [...list, entry];
    let rebalanced = false;
    if (useAutoColor && shouldRebalanceColors(nextList.map((p) => p.color))) {
      nextList = spreadProjectColors(nextList);
      rebalanced = true;
    }
    writeList(projectsFile, nextList);
    return { entry: nextList[nextList.length - 1], added: true, rebalanced };
  });
}

/** Répartit uniformément les couleurs de tous les projets dans projects.json. */
export function spreadProjectColorsFile(projectsFile) {
  return withProjectsLock(projectsFile, () => {
    const list = readList(projectsFile);
    if (!list.length) return [];
    const next = spreadProjectColors(list);
    writeList(projectsFile, next);
    return next;
  });
}

/** Retire un projet de la liste (ses fichiers ne sont pas touchés). */
export function removeProjectEntry(projectsFile, id) {
  withProjectsLock(projectsFile, () => {
    const list = readList(projectsFile);
    const next = list.filter((p) => p.id !== id);
    if (next.length === list.length) throw new Error(`Projet « ${id} » introuvable.`);
    writeList(projectsFile, next);
  });
}

/** Id libre dérivé du nom (« site », « site-2 »…). */
export function freeId(projectsFile, name) {
  const taken = new Set(readList(projectsFile).map((p) => p.id));
  const base = slugify(name);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 60)}-${n}`;
  return id;
}

/**
 * Tout en une fois (ligne de commande) : prépare le projet situé dans `dir` et l'ajoute à `projectsFile`.
 * Renvoie { project, added, files, warnings }.
 */
export function onboardProject({ toolRoot, projectsFile, dir, name, id, color, branch, force = false }) {
  const projectDir = expandPath(dir, process.cwd());
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) throw new Error(`Dossier introuvable : ${projectDir}`);
  if (!isGitRepo(projectDir)) throw new Error(`${projectDir} n'est pas un dépôt git (lance « git init » dedans d'abord).`);

  const warnings = [];
  const displayName = name || path.basename(projectDir);
  const projectId = id || freeId(projectsFile, displayName);
  const workBranch = branch || suggestBranch(projectDir);
  if (!BRANCH_RE.test(workBranch)) throw new Error(`Nom de branche invalide : ${workBranch}`);
  validateProjectEntry(projectsFile, { id: projectId, path: projectDir, name: displayName, color, branch: workBranch });

  const { files, config } = prepareProjectFiles({ toolRoot, dir: projectDir, name: displayName, branch: workBranch, force });
  if (config.checks.length === 0) warnings.push('Aucune commande de test détectée : seule la syntaxe des fichiers modifiés sera contrôlée.');
  if (config.stack === 'à préciser') warnings.push('Pile technique non reconnue : la première passe la déterminera.');
  if (!detectStack(projectDir).contextFile) warnings.push('Ni CLAUDE.md, ni AGENTS.md, ni README.md : la première passe décrira le projet à leur place.');

  const { entry, added } = upsertProjectEntry(projectsFile, { id: projectId, path: projectDir, name: displayName, color, branch: workBranch });
  return { project: entry, added, files, warnings };
}
