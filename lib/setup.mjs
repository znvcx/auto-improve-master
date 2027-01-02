// Assistant de configuration : prérequis du poste, fichier .env, choix de dossier et analyse d'un projet.
import { exec } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAgyCommand } from './agy-usage.mjs';
import { resolveCodexCommand } from './codex.mjs';
import { SSH_HOST_RE } from './deploy.mjs';
import { runAsync } from './exec.mjs';
import { grokHome, resolveGrokCommand } from './grok.mjs';
import { listBranches } from './git.mjs';
import { githubRepoUrl } from './github.mjs';
import { buildConfig, isGitRepo, listWorkflows, runnerStatus, slugify, suggestBranch } from './onboard.mjs';

/* ---------- Prérequis ---------- */

/** Lance une commande fixe (sans saisie utilisateur) ; le shell trouve aussi les scripts .cmd de Windows. */
function probe(command, timeout = 15000) {
  return new Promise((resolve) => {
    exec(command, { encoding: 'utf8', timeout, windowsHide: true }, (error, stdout = '', stderr = '') => {
      resolve({ ok: !error, out: (stdout || stderr || '').trim().split(/\r?\n/)[0] || '' });
    });
  });
}
const quote = (cmd) => (/[\s"]/.test(cmd) ? `"${cmd}"` : cmd);

const ENGINES = [
  {
    id: 'claude', label: 'Claude Code', bin: () => 'claude', keyVar: 'ANTHROPIC_API_KEY',
    // Sous macOS, les identifiants sont dans le trousseau : impossible à vérifier sans y accéder.
    logged: () => fs.existsSync(path.join(os.homedir(), '.claude', '.credentials.json')) || (process.platform === 'darwin' ? null : false),
    install: 'npm install -g @anthropic-ai/claude-code',
    login: 'claude   (puis suis les instructions de connexion, et quitte avec /exit)',
    url: 'https://www.npmjs.com/package/@anthropic-ai/claude-code',
  },
  {
    id: 'codex', label: 'Codex CLI (ChatGPT)', bin: resolveCodexCommand, keyVar: 'OPENAI_API_KEY',
    logged: () => fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json')),
    install: 'npm install -g @openai/codex',
    login: 'codex login',
    url: 'https://github.com/openai/codex',
  },
  {
    id: 'agy', label: 'Antigravity CLI (Gemini)', bin: resolveAgyCommand, keyVar: null,
    logged: () => null,
    install: 'Installe Google Antigravity, qui fournit la commande agy',
    login: 'agy   (connecte-toi au premier lancement)',
    url: 'https://antigravity.google',
  },
  {
    id: 'grok', label: 'Grok Build (xAI)', bin: resolveGrokCommand, keyVar: 'XAI_API_KEY',
    logged: () => fs.existsSync(path.join(grokHome(), 'auth.json')),
    install: process.platform === 'win32' ? 'irm https://x.ai/cli/install.ps1 | iex' : 'curl -fsSL https://x.ai/cli/install.sh | bash',
    login: 'grok login',
    url: 'https://docs.x.ai/build/overview',
  },
];

/**
 * Liste des vérifications du poste : { id, label, level ('ok' | 'warn' | 'bad' | 'off'), detail, help: { text, command, url } }.
 * « bad » bloque l'utilisation, « warn » limite certaines fonctions, « off » = facultatif absent.
 */
export async function checkPrerequisites() {
  const items = [];
  const major = Number(process.versions.node.split('.')[0]);
  items.push(major >= 22
    ? { id: 'node', label: 'Node.js', level: 'ok', detail: `version ${process.versions.node}` }
    : { id: 'node', label: 'Node.js', level: 'bad', detail: `version ${process.versions.node} : 22 ou plus récente nécessaire`, help: { text: 'Installe la version LTS de Node.js, puis relance l’outil.', url: 'https://nodejs.org' } });

  const [gitV, gitName, gitMail, ghV, ...engineV] = await Promise.all([
    probe('git --version'),
    probe('git config --global user.name'),
    probe('git config --global user.email'),
    probe('gh --version'),
    ...ENGINES.map((e) => probe(`${quote(e.bin())} --version`)),
  ]);

  if (!gitV.ok) {
    items.push({ id: 'git', label: 'git', level: 'bad', detail: 'introuvable', help: { text: 'Installe git, puis relance l’outil.', url: 'https://git-scm.com/downloads' } });
  } else if (!gitName.ok || !gitMail.ok || !gitName.out || !gitMail.out) {
    items.push({ id: 'git', label: 'git', level: 'bad', detail: `${gitV.out}, mais ton nom et ton e-mail ne sont pas configurés : les commits échoueront`, help: { text: 'Dans un terminal :', command: 'git config --global user.name "Ton Nom"\ngit config --global user.email "toi@exemple.com"' } });
  } else {
    items.push({ id: 'git', label: 'git', level: 'ok', detail: `${gitV.out}, commits signés ${gitName.out}` });
  }

  if (!ghV.ok) {
    items.push({ id: 'gh', label: 'GitHub CLI (gh)', level: 'warn', detail: 'non installé : issues, PR, idées et déploiements indisponibles', help: { text: 'Facultatif mais conseillé. Installe-le, puis connecte-toi :', command: 'gh auth login', url: 'https://cli.github.com' } });
  } else {
    const auth = process.env.GH_TOKEN || process.env.GITHUB_TOKEN ? { ok: true } : await probe('gh auth status');
    items.push(auth.ok
      ? { id: 'gh', label: 'GitHub CLI (gh)', level: 'ok', detail: `${ghV.out.replace(/^gh version /, 'version ')}, connecté` }
      : { id: 'gh', label: 'GitHub CLI (gh)', level: 'warn', detail: 'installé mais pas connecté', help: { text: 'Dans un terminal, puis suis les questions (GitHub.com, HTTPS, navigateur) :', command: 'gh auth login' } });
  }

  let engines = 0;
  ENGINES.forEach((e, i) => {
    const v = engineV[i];
    if (!v.ok) {
      items.push({ id: e.id, label: e.label, level: 'off', detail: 'non installé', help: { text: 'Pour l’installer :', command: e.install, url: e.url } });
      return;
    }
    engines += 1;
    const viaKey = e.keyVar && process.env[e.keyVar];
    const logged = viaKey ? true : e.logged();
    const how = viaKey ? `clé ${e.keyVar}` : (logged === null ? 'connexion non vérifiable' : (logged ? 'connecté' : 'connexion introuvable'));
    items.push({
      id: e.id, label: e.label, level: logged === false ? 'warn' : 'ok', detail: `${v.out}, ${how}`,
      ...(logged === false ? { help: { text: 'Connecte-toi une fois dans un terminal :', command: e.login } } : {}),
    });
  });
  if (!engines) {
    items.push({ id: 'engines', label: 'Moteur d’IA', level: 'bad', detail: 'aucun installé : il en faut au moins un', help: { text: 'Installe au moins Claude Code, Codex CLI, Antigravity CLI ou Grok Build (voir ci-dessus).' } });
  }
  return items;
}

/**
 * Claude Code a-t-il déjà approuvé ce dossier (boîte « faire confiance à ce dossier ») ?
 * Sinon, en mode non interactif, il ignore les réglages du projet (.claude/settings.json).
 * Retourne true ou false ; null si ~/.claude.json est absent ou illisible (impossible de juger).
 */
export function claudeTrustStatus(dir, home = os.homedir()) {
  let projects;
  try {
    projects = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).projects ?? {};
  } catch {
    return null;
  }
  const norm = (p) => String(p).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const wanted = norm(path.resolve(dir));
  return Object.entries(projects).some(([key, value]) => norm(key) === wanted && value?.hasTrustDialogAccepted === true);
}

/* ---------- Fichier .env ---------- */

/** Variables réglables depuis l'assistant ; les secrets ne sont jamais renvoyés en clair. */
export const ENV_KEYS = {
  PORT: { secret: false, re: /^\d{2,5}$/ },
  AIM_NO_OPEN: { secret: false, re: /^[01]$/ },
  ANTHROPIC_API_KEY: { secret: true, re: /^[\w.-]{10,300}$/ },
  OPENAI_API_KEY: { secret: true, re: /^[\w.-]{10,300}$/ },
  XAI_API_KEY: { secret: true, re: /^[\w.-]{10,300}$/ },
  GH_TOKEN: { secret: true, re: /^[\w.-]{10,300}$/ },
};

export function readEnvSummary(envFile) {
  const values = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  const out = {};
  for (const [key, spec] of Object.entries(ENV_KEYS)) {
    const v = values[key];
    out[key] = !v ? { set: false } : spec.secret ? { set: true, hint: `…${v.slice(-4)}` } : { set: true, value: v };
  }
  return { exists: fs.existsSync(envFile), values: out };
}

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/**
 * Met à jour .env sans toucher aux autres lignes ni aux commentaires.
 * `updates` : { CLE: 'valeur' } pour écrire, { CLE: '' } ou null pour effacer ; les clés absentes restent telles quelles.
 */
export function writeEnvValues(envFile, exampleFile, updates) {
  for (const [key, value] of Object.entries(updates)) {
    const spec = ENV_KEYS[key];
    if (!spec) throw new Error(`Réglage inconnu : ${key}`);
    if (value && !spec.re.test(String(value))) throw new Error(`Valeur invalide pour ${key}.`);
  }
  let text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : (fs.existsSync(exampleFile) ? fs.readFileSync(exampleFile, 'utf8') : '');
  const lines = text.split(/\r?\n/);
  for (const [key, raw] of Object.entries(updates)) {
    const value = raw ? String(raw) : '';
    const idx = lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(l));
    if (value) {
      if (idx >= 0) lines[idx] = `${key}=${value}`;
      else {
        // Décommente la ligne d'exemple si elle existe, sinon ajoute à la fin.
        const commented = lines.findIndex((l) => new RegExp(`^\\s*#\\s*${key}\\s*=`).test(l));
        if (commented >= 0) lines[commented] = `${key}=${value}`;
        else lines.push(`${key}=${value}`);
      }
      process.env[key] = value;
    } else if (idx >= 0) {
      lines[idx] = `# ${key}=`;
      delete process.env[key];
    }
  }
  text = lines.join('\n').replace(/\n*$/, '\n');
  const tmp = `${envFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, envFile);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nettoyage best-effort */ }
    throw err;
  }
}

/* ---------- Choix d'un dossier ---------- */

function windowsDrives() {
  const drives = [];
  for (let c = 67; c <= 90; c++) { // C: à Z:
    const d = `${String.fromCharCode(c)}:\\`;
    try { fs.accessSync(d); drives.push({ name: d, path: d, isGit: false }); } catch { /* lecteur absent */ }
  }
  return drives;
}

/**
 * Sous-dossiers de `dir` (dossier personnel par défaut), dépôts git signalés.
 * Sans `dir` sous Windows avec `drives` : la liste des lecteurs.
 */
export function browseFolder(dir, { drives = false } = {}) {
  if (drives && process.platform === 'win32') return { dir: '', parent: null, entries: windowsDrives(), home: os.homedir() };
  const target = path.resolve(dir || os.homedir());
  let dirents;
  try {
    dirents = fs.readdirSync(target, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Dossier illisible : ${target} (${err.code || err.message})`);
  }
  const entries = dirents
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !['node_modules', '$RECYCLE.BIN', 'System Volume Information'].includes(d.name))
    .map((d) => {
      const p = path.join(target, d.name);
      return { name: d.name, path: p, isGit: fs.existsSync(path.join(p, '.git')) };
    })
    .sort((a, b) => Number(b.isGit) - Number(a.isGit) || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }))
    .slice(0, 500);
  const up = path.dirname(target);
  const parent = up !== target ? up : (process.platform === 'win32' ? '' : null);
  return { dir: target, parent, entries, home: os.homedir(), isGit: fs.existsSync(path.join(target, '.git')) };
}

/* ---------- Analyse d'un dossier de projet ---------- */

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function pickDefaultSshHost(existingProjects = [], fallbackHost = '') {
  const counts = new Map();
  for (const p of existingProjects) {
    const h = String(p?.ynhSshHost || '').trim();
    if (h) counts.set(h, (counts.get(h) || 0) + 1);
  }
  if (!counts.size) return String(fallbackHost || '').trim();
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function parseGithubRepo(remoteUrl) {
  const url = githubRepoUrl(remoteUrl);
  if (!url) return '';
  const m = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)$/i.exec(url);
  return m ? m[1] : '';
}

/** Déduit les champs de déploiement YunoHost à partir du dépôt git local et des projets existants. */
export async function inferYunohostSuggestions(dir, { ynhSuffix = '_ynh', existingProjects = [], defaultSshHost = '' } = {}) {
  const suffix = String(ynhSuffix || '_ynh').trim() || '_ynh';
  const target = path.resolve(dir);
  const remoteRes = await runAsync('git', ['remote', 'get-url', 'origin'], target, { timeoutMs: 5000 });
  const originUrl = remoteRes.status === 0 ? String(remoteRes.stdout || '').trim() : '';
  const githubRepo = parseGithubRepo(originUrl);
  const baseName = githubRepo ? githubRepo.split('/')[1] : path.basename(target);
  const ynhAppName = slugify(baseName);
  const ynhRepoUrl = githubRepo ? `https://github.com/${githubRepo}${suffix}` : '';
  const siblingPath = path.join(path.dirname(target), `${path.basename(target)}${suffix}`);
  const hasSibling = fs.existsSync(siblingPath) && fs.statSync(siblingPath).isDirectory();
  const ynhSshHost = pickDefaultSshHost(existingProjects, defaultSshHost);
  return {
    githubRepo,
    ynhAppName,
    ynhRepoUrl,
    ynhPath: hasSibling ? siblingPath : '',
    ynhPathCandidate: siblingPath,
    ynhSshHost,
    ynhBranch: 'main',
    ynhSuffix: suffix,
  };
}

/** Tout ce que l'assistant doit savoir pour proposer une configuration du projet situé dans `dir`. */
export async function inspectProject(toolRoot, dir, name, options = {}) {
  const target = path.resolve(dir);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    return { ok: false, error: `Dossier introuvable : ${target}` };
  }
  const top = isGitRepo(target);
  if (!top) {
    // L'assistant peut proposer de créer le dépôt : il lui faut quand même les réglages devinés.
    const baseName = name || path.basename(target);
    return {
      ok: false, notGit: true, path: target, error: 'Ce dossier n’est pas un dépôt git.',
      suggestedName: baseName, branches: [], currentBranch: '', suggestedBranch: 'main', workflows: listWorkflows(target),
      contextFiles: ['CLAUDE.md', 'AGENTS.md', 'README.md'].filter((f) => fs.existsSync(path.join(target, f))),
      proposed: buildConfig(target, baseName), config: null, runner: 'absent',
    };
  }
  const norm = (p) => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase());
  if (norm(top) !== norm(target)) {
    return { ok: false, path: target, suggestion: top, error: `Ce dossier fait partie du dépôt ${top} : choisis plutôt la racine du dépôt.` };
  }
  const config = readJson(path.join(target, 'scripts', 'auto-improve', 'config.json'));
  const [branches, suggestions] = await Promise.all([
    listBranches(target),
    inferYunohostSuggestions(target, options).catch(() => ({
      githubRepo: '', ynhAppName: slugify(path.basename(target)), ynhRepoUrl: '', ynhPath: '',
      ynhPathCandidate: '', ynhSshHost: pickDefaultSshHost(options.existingProjects, options.defaultSshHost),
      ynhBranch: 'main', ynhSuffix: String(options.ynhSuffix || '_ynh').trim() || '_ynh',
    })),
  ]);
  return {
    ok: true,
    path: target,
    suggestedName: config?.name || name || path.basename(target),
    branches: branches.local,
    currentBranch: branches.current,
    suggestedBranch: config?.branch || suggestBranch(target),
    workflows: listWorkflows(target),
    contextFiles: ['CLAUDE.md', 'AGENTS.md', 'README.md'].filter((f) => fs.existsSync(path.join(target, f))),
    // Réglages proposés pour un nouveau projet ; « config » = config.json existant, prioritaire.
    proposed: buildConfig(target, config?.name || name || path.basename(target)),
    config,
    suggestions,
    runner: runnerStatus(toolRoot, target, name || ''),
    claudeTrusted: claudeTrustStatus(target),
  };
}

/* ---------- Test de connexion SSH (YunoHost) ---------- */

function diagnoseSshError(host, rawOutput) {
  const detail = String(rawOutput || '').trim().split(/\r?\n/)[0] || '';
  const low = rawOutput.toLowerCase();
  if (low.includes('permission denied') || low.includes('publickey')) {
    const noUserHint = !host.includes('@') && /^[\d.]+$/.test(host)
      ? ' Tu as saisi une IP sans utilisateur : ajoute « utilisateur@ » devant l’IP ou crée un alias dans ~/.ssh/config.'
      : '';
    return {
      message: `Authentification SSH refusée pour « ${host} ».${noUserHint}`,
      hint: 'Vérifie que ta clé publique est bien dans ~/.ssh/authorized_keys sur le serveur, sans phrase secrète (ou chargée dans ssh-agent), et que l’utilisateur dans ~/.ssh/config est le bon.',
      detail,
    };
  }
  if (low.includes('host key verification failed') || low.includes('authenticity of host')) {
    return {
      message: `L’empreinte du serveur « ${host} » n’est pas encore approuvée.`,
      hint: `Ouvre un terminal, lance « ssh ${host} » une première fois et réponds « yes » pour enregistrer le serveur.`,
      detail,
    };
  }
  if (low.includes('could not resolve hostname') || low.includes('name or service not known')) {
    return {
      message: `Hôte « ${host} » introuvable.`,
      hint: 'Vérifie l’orthographe de l’alias dans ~/.ssh/config (ligne « Host … ») ou de l’adresse IP / nom de domaine.',
      detail,
    };
  }
  if (low.includes('timed out') || low.includes('connection refused') || low.includes('no route to host')) {
    return {
      message: `Serveur « ${host} » injoignable (connexion refusée ou délai dépassé).`,
      hint: 'Vérifie l’adresse IP, le port SSH (dans ~/.ssh/config si différent de 22) et que le serveur est accessible.',
      detail,
    };
  }
  if (low.includes('enoent') || low.includes('not recognized') || low.includes('introuvable')) {
    return {
      message: 'La commande « ssh » est introuvable sur cet ordinateur.',
      hint: 'Installe le client OpenSSH (sous Windows : Paramètres › Fonctionnalités facultatives › Client OpenSSH).',
      detail,
    };
  }
  return {
    message: `Connexion SSH impossible vers « ${host} ».`,
    hint: 'Vérifie ton alias ~/.ssh/config et ta clé SSH en suivant le guide ci-dessous.',
    detail,
  };
}

/**
 * Teste la connexion SSH non interactive (BatchMode=yes) puis sudo -n /usr/bin/yunohost.
 * `runner` est injectable pour les tests unitaires.
 */
export async function testSshConnection(rawHost, { runner = runAsync } = {}) {
  const host = String(rawHost || '').trim();
  if (!host) throw new Error('Indique d’abord l’hôte SSH du serveur (ex. yunohost ou root@ip).');
  if (!SSH_HOST_RE.test(host)) {
    throw new Error('Hôte SSH invalide : indique un alias (~/.ssh/config), un nom de domaine ou utilisateur@ip.');
  }

  const ping = await runner(
    'ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', host, 'echo', '__AIM_SSH_OK__'],
    process.cwd(),
    { timeoutMs: 12000 },
  );
  if (ping.status !== 0 || !String(ping.stdout || '').includes('__AIM_SSH_OK__')) {
    return { ok: false, stage: 'ssh', ...diagnoseSshError(host, `${ping.stderr || ''}\n${ping.stdout || ''}`) };
  }

  const sudoCheck = await runner(
    'ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', host, 'sudo -n /usr/bin/yunohost --version'],
    process.cwd(),
    { timeoutMs: 12000 },
  );
  if (sudoCheck.status !== 0) {
    const detail = String(sudoCheck.stderr || sudoCheck.stdout || '').trim().split(/\r?\n/)[0] || '';
    return {
      ok: false,
      stage: 'sudo',
      message: `Connexion SSH réussie vers « ${host} », mais « sudo -n /usr/bin/yunohost » ne passe pas sans mot de passe.`,
      hint: 'Connecte-toi en root dans ~/.ssh/config, ou exécute sur le serveur la commande sudoers indiquée à l’étape 4 du guide.',
      detail,
    };
  }

  const version = String(sudoCheck.stdout || '').trim().split(/\r?\n/)[0] || '';
  return {
    ok: true,
    message: version
      ? `Connexion SSH et droits YunoHost OK (${version}).`
      : 'Connexion SSH et droits YunoHost OK.',
  };
}
