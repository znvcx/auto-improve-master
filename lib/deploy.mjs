import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runAsync, spawnStreaming } from './exec.mjs';
import { BRANCH_RE, ensureWorkBranch, workBranch } from './git.mjs';
import { githubRepoUrl } from './github.mjs';
import { DEFAULT_CONFIG } from './app-config.mjs';

const YNH_REPO_URL_RE = /^https:\/\/[a-zA-Z0-9._~:/?#[\]@!$&()*+,;=%-]+$/;
export const SSH_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._@:-]*$/;
const YNH_VERSION_RE = /^version\s*=\s*"[^"]*"/m;
const YNH_SOURCE_SECTION_RE = /(\[resources\.sources\.main\][\s\S]*?)(?=\n\[|\s*$)/;
const YNH_URL_RE = /^(\s*url\s*=\s*)"[^"]*"/m;
const YNH_SHA256_RE = /^(\s*sha256\s*=\s*)"[^"]*"/m;

/**
 * Vérifie que manifest.toml contient les champs requis pour une mise à jour YunoHost.
 */
export function hasYnhManifestFields(manifestContent) {
  if (!YNH_VERSION_RE.test(manifestContent)) return false;
  const section = manifestContent.match(YNH_SOURCE_SECTION_RE)?.[1];
  return Boolean(section && YNH_URL_RE.test(section) && YNH_SHA256_RE.test(section));
}

function readValidYnhManifest(manifestPath, stepId, appendLog) {
  if (!fs.existsSync(manifestPath)) {
    appendLog(stepId, `Fichier manifest.toml introuvable dans ${path.dirname(manifestPath)}.\n`);
    return { ok: false, detail: 'manifest.toml introuvable dans le dépôt YunoHost' };
  }
  const content = fs.readFileSync(manifestPath, 'utf8');
  if (!hasYnhManifestFields(content)) {
    appendLog(
      stepId,
      'Le fichier manifest.toml ne contient pas les champs attendus (version, url et sha256 dans [resources.sources.main]).\n',
    );
    return { ok: false, detail: 'manifest.toml invalide dans le dépôt YunoHost' };
  }
  return { ok: true, content };
}

export function updateYnhManifest(manifestContent, version, archiveUrl, sha256) {
  let updated = manifestContent.replace(YNH_VERSION_RE, () => `version = "${version}~ynh1"`);

  updated = updated.replace(YNH_SOURCE_SECTION_RE, (section) =>
    section
      .replace(YNH_URL_RE, (_m, prefix) => `${prefix}"${archiveUrl}"`)
      .replace(YNH_SHA256_RE, (_m, prefix) => `${prefix}"${sha256}"`),
  );

  return updated;
}

/**
 * Écrit le nouveau numéro partout où le projet le porte.
 * Retourne les fichiers à commiter : package.json, package-lock.json et, s'il y a des nouveautés en attente, le changelog.
 */
export async function bumpVersion(projectPath, version) {
  const files = [];
  const rewrite = (file, change) => {
    const full = path.join(projectPath, file);
    const raw = fs.readFileSync(full, 'utf8');
    const data = JSON.parse(raw);
    change(data);
    const text = `${JSON.stringify(data, null, 2)}\n`;
    fs.writeFileSync(full, raw.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text);
    files.push(file);
  };

  rewrite('package.json', (pkg) => { pkg.version = version; });

  // Un verrou non suivi par Git (ou absent) n'est pas touché : « git add » le refuserait.
  const tracked = await runAsync('git', ['ls-files', '--error-unmatch', 'package-lock.json'], projectPath);
  if (tracked.status === 0) {
    rewrite('package-lock.json', (lock) => {
      lock.version = version;
      if (lock.packages?.['']) lock.packages[''].version = version;
    });
  }

  const script = path.join(projectPath, 'scripts', 'changelog.mjs');
  const notes = path.join(projectPath, 'public', 'changelog.json');
  if (fs.existsSync(script) && fs.existsSync(notes) && JSON.parse(fs.readFileSync(notes, 'utf8'))[0]?.version === null) {
    const res = await runAsync('node', ['scripts/changelog.mjs', '--release', version], projectPath);
    if (res.status !== 0) throw new Error(`changelog : ${(res.stderr || res.stdout || '').trim()}`);
    files.push('public/changelog.json');
  }
  return files;
}

// Retourne le corps complet (Buffer) : la lecture fait partie de chaque tentative.
export async function fetchWithRetry(url, { retries = 3, delayMs = 2000, timeoutMs = 120000, onRetry } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // Sans délai, une connexion qui ne répond plus figerait la release indéfiniment ;
      // le signal couvre aussi la lecture du corps.
      const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (resp.ok) return Buffer.from(await resp.arrayBuffer());
      lastError = new Error(`HTTP ${resp.status}`);
    } catch (err) {
      lastError = err;
    }
    if (attempt < retries) {
      onRetry?.(attempt, lastError);
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
  throw lastError || new Error('Échec du téléchargement');
}

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REPO_URL_RE = /^https:\/\/([\w.-]+(?::\d+)?)\/([\w.-]+\/[\w.-]+)$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ghHistoryCache = new Map(); // file -> { lastDeploy, at }
const git = (dir, args) => runAsync('git', args, dir, { timeoutMs: 15000 });
const validSha = (sha) => typeof sha === 'string' && SHA_RE.test(sha);

function deployText(ctx, name) {
  const key = 'content.deploy' + name;
  return ctx.getConfig?.(key) || DEFAULT_CONFIG[key];
}

function jsonResult(result) {
  try {
    return result.status === 0 ? JSON.parse(result.stdout) : null;
  } catch {
    return null;
  }
}

async function remoteSha(dir, ref) {
  const result = await git(dir, ['ls-remote', '--exit-code', 'origin', ref]);
  const [sha, name, ...rest] = result.stdout.trim().split(/\s+/);
  return result.status === 0 && validSha(sha) && name === ref && !rest.length ? sha : null;
}

function saveRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(record) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function validConfirmation(value) {
  return value && validSha(value.sha) && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at));
}

function validPublication(value) {
  return validConfirmation(value) && validSha(value.packageSha) && typeof value.tag === 'string' &&
    /^v\d+\.\d+\.\d+$/.test(value.tag);
}

export async function checkDeployment(project, ctx = {}, { preview = false } = {}) {
  const { path: dir, deployType: type, workflow } = project;
  const ynh = type === 'yunohost';
  const branch = workBranch(project);
  const status = (code, text, eligible = false, extra = {}) => ({
    type, workflow, code, message: deployText(ctx, text), eligible, ...extra,
  });
  const unknown = () => ({ state: status('unknown', 'Unknown') });
  if (!BRANCH_RE.test(branch) || (!ynh && (typeof workflow !== 'string' || !workflow.trim() ||
      workflow.startsWith('-') || /[\r\n]/.test(workflow)))) return unknown();

  const ref = 'refs/heads/' + branch;
  const [origin, remote, local, gitDir] = await Promise.all([
    git(dir, ['remote', 'get-url', 'origin']),
    remoteSha(dir, ref),
    git(dir, ['rev-parse', '--verify', ref]),
    git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ]);
  const localSha = local.stdout.trim();
  if (origin.status !== 0 || !remote || local.status !== 0 || !validSha(localSha) ||
      gitDir.status !== 0 || !path.isAbsolute(gitDir.stdout.trim())) return unknown();

  const originUrl = origin.stdout.trim();
  const repoUrl = githubRepoUrl(originUrl, project.githubRepo);
  const github = repoUrl?.match(REPO_URL_RE);
  if (!ynh && !github) return unknown();
  const repoArgs = github ? ['--repo', github[1] + '/' + github[2]] : [];
  let packageUrl;
  const identity = [originUrl, branch, type];
  if (ynh) {
    const packageBranch = project.ynhBranch || 'main';
    if (!project.ynhPath || !BRANCH_RE.test(packageBranch)) return unknown();
    const packageOrigin = await git(project.ynhPath, ['remote', 'get-url', 'origin']);
    if (packageOrigin.status !== 0) return unknown();
    const packageRemote = packageOrigin.stdout.trim();
    packageUrl = githubRepoUrl(packageRemote);
    const configured = String(project.ynhRepoUrl || '').replace(/\/tree\/.*$/, '').replace(/\/+$/, '').replace(/\.git$/, '');
    if (project.ynhSshHost && (!REPO_URL_RE.test(packageUrl || '') ||
        (configured && configured !== packageUrl))) return unknown();
    identity.push(project.githubRepo || repoUrl, packageRemote, packageBranch);
  } else {
    identity.push(repoUrl, workflow);
  }

  const key = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const file = path.join(gitDir.stdout.trim(), 'aim-deployments', key + '.json');
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record?.version !== 1 || (record.lastDeploy !== null && !validConfirmation(record.lastDeploy)) ||
        (record.published !== undefined && !validPublication(record.published)) ||
        !record.installed || typeof record.installed !== 'object' || Array.isArray(record.installed) ||
        Object.values(record.installed).some((entry) => !validPublication(entry))) throw new Error('Historique invalide');
  } catch (err) {
    if (err.code !== 'ENOENT') return { state: status('unknown', 'StorageError') };
  }
  if (!record) {
    record = { version: 1, lastDeploy: null, installed: {} };
    if (!ynh) {
      const ttlMs = Math.max(0, Number(ctx.getConfig?.('performance.statusCacheSec') ?? 0)) * 1000;
      const cached = ttlMs > 0 ? ghHistoryCache.get(file) : null;
      if (cached && Date.now() - cached.at < ttlMs) {
        record.lastDeploy = cached.lastDeploy;
      } else {
        const runs = jsonResult(await runAsync('gh', [
          'run', 'list', '--workflow', workflow, '--branch', branch, '--status', 'success', '--limit', '1',
          '--json', 'databaseId,headSha,createdAt', ...repoArgs,
        ], dir));
        if (!Array.isArray(runs)) return unknown();
        if (runs.length) {
          const run = runs[0];
          if (!validConfirmation({ sha: run?.headSha, at: run?.createdAt }) ||
              !Number.isSafeInteger(run.databaseId) || run.databaseId < 1) return unknown();
          record.lastDeploy = { sha: run.headSha, at: run.createdAt, runId: run.databaseId, source: 'github-history' };
        }
        if (ttlMs > 0) ghHistoryCache.set(file, { lastDeploy: record.lastDeploy, at: Date.now() });
      }
    }
  }

  const target = JSON.stringify([project.ynhSshHost, project.ynhAppName || project.id]);
  const lastDeploy = ynh ? (record.installed[target] || null) : record.lastDeploy;
  const published = record.published;
  const info = { remoteSha: remote, lastDeploy, published };
  const result = (code, label, eligible = false) => ({
    state: status(code, label, eligible, info), record, file, repoArgs, repoUrl, packageUrl, target,
  });
  const retry = ynh && project.ynhSshHost && published?.sha === remote && lastDeploy?.packageSha !== published.packageSha;
  if (!preview && localSha !== remote && !retry) {
    if (ynh) return result('sync', 'SyncFirst');
    // Un push externe peut avoir introduit des objets Git encore absents du clone.
    const known = await git(dir, ['cat-file', '-e', remote + '^{commit}']);
    if (known.status !== 0) {
      const fetch = await git(dir, ['fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', ref]);
      if (fetch.status !== 0) return unknown();
    }
    const ancestor = await git(dir, ['merge-base', '--is-ancestor', localSha, remote]);
    if (ancestor.status === 1) return result('sync', 'PushFirst');
    if (ancestor.status !== 0) return unknown();
  }
  if (retry) return result('retry', 'Retry', true);

  const previous = ynh ? published : lastDeploy;
  const policy = 'features.requireNewDeployCommit';
  if (previous?.sha === remote && (ctx.getConfig?.(policy) ?? DEFAULT_CONFIG[policy])) {
    return ynh && !project.ynhSshHost ? result('manual', 'Manual') : result('current', 'Current');
  }
  return previous ? result('new', 'New', true) : result('first', 'First', true);
}

export async function deploymentStatus(project, ctx, options) {
  return (await checkDeployment(project, ctx, options)).state;
}

function workflowRunId(output, repoUrl) {
  const prefix = repoUrl.toLowerCase() + '/actions/runs/';
  const lines = output.trim().split(/\r?\n/).map((line) => line.trim());
  const matches = lines.filter((line) => line.toLowerCase().startsWith(prefix))
    .map((line) => line.slice(prefix.length)).filter((id) => /^[1-9]\d*$/.test(id));
  return matches.length === 1 ? matches[0] : null;
}

export async function deployGithubWorkflow(project, stepId, ctx) {
  const { appendLog, setActiveChild } = ctx;
  if (typeof project.workflow !== 'string' || !project.workflow.trim()) {
    appendLog(stepId, 'Erreur : aucun fichier de workflow configuré (« workflow », ex. deploy.yml).\n');
    return { outcome: 'échec', detail: 'Workflow GitHub Actions non configuré' };
  }
  const branch = workBranch(project);
  const branchCheck = await ensureWorkBranch(project.path, { branch });
  if (!branchCheck.ok) return { outcome: 'échec', detail: branchCheck.error };

  const check = ctx.deployment || await checkDeployment({ ...project, deployType: 'github-workflow' }, ctx);
  if (!check.state.eligible) return { outcome: 'sauté', detail: check.state.message };
  // Une tentative indéterminée ne doit pas devenir la référence via la reprise de l'historique.
  saveRecord(check.file, check.record);

  appendLog(stepId, 'Lancement du workflow ' + project.workflow + ' sur ' + branch + '…\n');
  const dispatch = await runAsync('gh', [
    'workflow', 'run', project.workflow, '--ref', branch, ...check.repoArgs,
  ], project.path);
  appendLog(stepId, dispatch.stdout + dispatch.stderr);
  if (dispatch.status !== 0) return { outcome: 'échec', detail: 'gh workflow run en échec' };
  const unconfirmed = () => ({ outcome: 'échec', detail: deployText(ctx, 'Unconfirmed') });
  const id = workflowRunId(dispatch.stdout, check.repoUrl);
  if (!id) return unconfirmed();

  const watchCode = await spawnStreaming('gh', [
    'run', 'watch', id, '--exit-status', ...check.repoArgs,
  ], project.path, { onData: (chunk) => appendLog(stepId, chunk), onChild: setActiveChild });
  if (watchCode !== 0) return { outcome: 'échec', detail: 'Workflow ' + project.workflow + ' en échec' };
  const run = jsonResult(await runAsync('gh', [
    'run', 'view', id, '--json', 'databaseId,headSha,headBranch,event,status,conclusion', ...check.repoArgs,
  ], project.path));
  if (String(run?.databaseId) !== id || !validSha(run.headSha) || run.headBranch !== branch ||
      run.event !== 'workflow_dispatch' || run.status !== 'completed' || run.conclusion !== 'success') return unconfirmed();

  check.record.lastDeploy = { sha: run.headSha, at: new Date().toISOString(), runId: run.databaseId, source: 'github-dispatch' };
  saveRecord(check.file, check.record);
  return { outcome: 'déployé', detail: 'Workflow ' + project.workflow + ' réussi (' + run.headSha.slice(0, 7) + ')' };
}


async function installYnh(project, appName, check, stepId, ctx) {
  const { appendLog, setActiveChild } = ctx;
  const published = check.record.published;
  const url = check.packageUrl + '/tree/' + published.packageSha;
  const sshArgs = ['-o', 'BatchMode=yes', '--', project.ynhSshHost];
  const sshCode = await spawnStreaming('ssh', [
    ...sshArgs, `sudo -n /usr/bin/yunohost app upgrade ${appName} -u '${url}'`,
  ], project.path, { onData: (chunk) => appendLog(stepId, chunk), onChild: setActiveChild });
  if (sshCode !== 0) return { outcome: 'échec', detail: `${published.tag} publiée, mais yunohost app upgrade en échec` };
  const revision = await runAsync('ssh', [
    ...sshArgs, `sudo -n /usr/bin/yunohost app setting ${appName} current_revision`,
  ], project.path);
  const installedRevision = revision.status === 0 ? revision.stdout.trim() : '';
  let confirmed = installedRevision === published.packageSha;
  let source = 'yunohost-ssh';
  if (!confirmed && revision.status === 0 && !installedRevision) {
    const info = jsonResult(await runAsync('ssh', [
      ...sshArgs, `sudo -n /usr/bin/yunohost app info ${appName} --output-as json`,
    ], project.path));
    const expectedVersion = `${published.tag.replace(/^v/, '')}~ynh1`;
    if (info?.version === expectedVersion) {
      confirmed = true;
      source = 'yunohost-ssh-version';
    } else {
      appendLog(
        stepId,
        `Confirmation YunoHost impossible : current_revision vide et version installée ${info?.version || 'inconnue'} (attendu : ${expectedVersion}).\n`,
      );
    }
  } else if (!confirmed) {
    appendLog(
      stepId,
      `Confirmation YunoHost impossible : current_revision=${installedRevision || 'erreur'} (attendu : ${published.packageSha}).\n`,
    );
  }
  if (!confirmed) {
    return { outcome: 'échec', detail: deployText(ctx, 'Unconfirmed') };
  }
  check.record.installed[check.target] = { ...published, at: new Date().toISOString(), source };
  saveRecord(check.file, check.record);
  return { outcome: 'déployé', detail: `${published.tag} publiée + YunoHost à jour` };
}

export async function deployYnh(project, version, stepId, ctx) {
  const { appendLog, setActiveChild } = ctx;
  const tag = `v${version}`;
  const ynhPath = project.ynhPath;
  const appName = project.ynhAppName || project.id;

  if (!/^(?!-)[a-z0-9_-]+$/i.test(appName)) {
    return { outcome: 'échec', detail: `Nom d'app YunoHost invalide : ${appName}` };
  }
  if (project.ynhRepoUrl && !YNH_REPO_URL_RE.test(project.ynhRepoUrl)) {
    return { outcome: 'échec', detail: 'ynhRepoUrl invalide' };
  }
  if (project.ynhSshHost && !SSH_HOST_RE.test(project.ynhSshHost)) {
    return { outcome: 'échec', detail: 'ynhSshHost invalide' };
  }
  if (!ynhPath || !fs.existsSync(ynhPath)) {
    appendLog(stepId, `Dépôt YunoHost introuvable : ${ynhPath}\n`);
    return { outcome: 'échec', detail: 'Dépôt YunoHost introuvable' };
  }

  const branch = workBranch(project);
  const ynhBranch = project.ynhBranch || 'main';
  const mainCheck = await ensureWorkBranch(project.path, { autoCheckout: false, branch });
  if (!mainCheck.ok) {
    appendLog(stepId, `Erreur : ${mainCheck.error}\n`);
    return { outcome: 'échec', detail: mainCheck.error };
  }
  const ynhBranchCheck = await ensureWorkBranch(ynhPath, { autoCheckout: false, branch: ynhBranch });
  if (!ynhBranchCheck.ok) {
    appendLog(stepId, `Erreur dépôt YunoHost : ${ynhBranchCheck.error}\n`);
    return { outcome: 'échec', detail: `dépôt YunoHost : ${ynhBranchCheck.error}` };
  }
  const ynhStatus = await runAsync('git', ['status', '--porcelain'], ynhPath);
  if (ynhStatus.status !== 0 || ynhStatus.stdout.trim()) {
    appendLog(stepId, 'Le dépôt YunoHost a des modifications non commitées.\n');
    return { outcome: 'échec', detail: 'Dépôt YunoHost non propre' };
  }
  // Le commit de release ne doit emporter que les fichiers de version.
  const appStatus = await runAsync('git', ['status', '--porcelain', '--untracked-files=no'], project.path);
  if (appStatus.status !== 0 || appStatus.stdout.trim()) {
    appendLog(stepId, `Le dépôt de ${project.name} a des modifications non commitées : commite-les ou annule-les avant la release.\n`);
    return { outcome: 'échec', detail: 'Dépôt projet non propre' };
  }

  const check = ctx.deployment || await checkDeployment({ ...project, deployType: 'yunohost' }, ctx);
  if (!check.state.eligible) return { outcome: 'sauté', detail: check.state.message };
  if (check.state.code === 'retry') return installYnh(project, appName, check, stepId, ctx);
  if (!VERSION_RE.test(version)) return { outcome: 'échec', detail: 'Version invalide (format X.Y.Z)' };

  const localTag = await runAsync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], project.path);
  if (localTag.status === 0 && localTag.stdout.trim()) {
    appendLog(stepId, `Le tag ${tag} existe déjà localement.\n`);
    return { outcome: 'échec', detail: `Tag ${tag} déjà existant` };
  }
  const remoteTag = await runAsync('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], project.path, {
    timeoutMs: 15000,
  });
  if (remoteTag.status === 0 && remoteTag.stdout.trim()) {
    appendLog(stepId, `Le tag ${tag} existe déjà sur origin.\n`);
    return { outcome: 'échec', detail: `Tag ${tag} déjà sur origin` };
  }
  let githubRepo = project.githubRepo;
  if (!githubRepo) {
    // Sans « githubRepo » dans projects.json : le dépôt GitHub du projet lui-même.
    const r = await runAsync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], project.path);
    githubRepo = r.status === 0 ? r.stdout.trim() : '';
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) {
    appendLog(stepId, 'Dépôt GitHub inconnu : ajoute « githubRepo » (propriétaire/nom) dans projects.json.\n');
    return { outcome: 'échec', detail: 'Dépôt GitHub inconnu (githubRepo)' };
  }

  const manifestPath = path.join(ynhPath, 'manifest.toml');
  const initialManifest = readValidYnhManifest(manifestPath, stepId, appendLog);
  if (!initialManifest.ok) {
    return { outcome: 'échec', detail: initialManifest.detail };
  }
  saveRecord(check.file, check.record);

  if (project.ynhSshHost) {
    appendLog(stepId, `0. Vérification de la connexion SSH (${project.ynhSshHost})…\n`);
    const sshPing = await runAsync(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', project.ynhSshHost, 'true'],
      project.path,
      { timeoutMs: 15000 },
    );
    if (sshPing.status !== 0) {
      const msg = (sshPing.stderr || sshPing.stdout || '').trim();
      appendLog(stepId, `Connexion SSH impossible vers ${project.ynhSshHost}${msg ? ` : ${msg}` : ''}\n`);
      return { outcome: 'échec', detail: `SSH ${project.ynhSshHost} inaccessible` };
    }
  }

  appendLog(stepId, `1. Exécution de npm test sur ${project.name}…\n`);
  const testCode = await spawnStreaming('npm', ['test'], project.path, {
    onData: (c) => appendLog(stepId, c),
    onChild: setActiveChild,
  });
  if (testCode !== 0) return { outcome: 'échec', detail: 'npm test en échec' };
  const ref = `refs/heads/${branch}`;
  const [testedHead, currentRemote] = await Promise.all([
    git(project.path, ['rev-parse', 'HEAD']),
    remoteSha(project.path, ref),
  ]);
  if (testedHead.status !== 0 || testedHead.stdout.trim() !== check.state.remoteSha ||
      currentRemote !== check.state.remoteSha) {
    return { outcome: 'sauté', detail: deployText(ctx, 'SyncFirst') };
  }

  appendLog(stepId, `\n2. Passage à la version ${version}, commit et tag ${tag}…\n`);
  const versionFiles = await bumpVersion(project.path, version);
  appendLog(stepId, `Fichiers mis à jour : ${versionFiles.join(', ')}\n`);

  for (const [cmd, args] of [
    ['git', ['add', ...versionFiles]],
    ['git', ['commit', '-m', `chore: release ${tag}`, '--only', '--', ...versionFiles]],
    ['git', ['tag', tag]],
    ['git', ['push', '--atomic', 'origin', branch, `refs/tags/${tag}`]],
  ]) {
    const c = await spawnStreaming(cmd, args, project.path, {
      onData: (chunk) => appendLog(stepId, chunk),
      onChild: setActiveChild,
    });
    if (c !== 0) return { outcome: 'échec', detail: `${cmd} ${args.join(' ')} en échec` };
  }
  const releasedSha = await remoteSha(project.path, `refs/tags/${tag}`);
  if (!releasedSha) return { outcome: 'échec', detail: deployText(ctx, 'Unconfirmed') };

  appendLog(stepId, `\n3. Création de la release GitHub ${tag}…\n`);
  const relCode = await spawnStreaming(
    'gh',
    ['release', 'create', tag, '--title', tag, '--generate-notes'],
    project.path,
    {
      onData: (c) => appendLog(stepId, c),
      onChild: setActiveChild,
    },
  );
  if (relCode !== 0) return { outcome: 'échec', detail: 'gh release create en échec' };

  const archiveUrl = `https://github.com/${githubRepo}/archive/refs/tags/${tag}.tar.gz`;
  appendLog(stepId, `\n4. Calcul du SHA256 de ${archiveUrl}…\n`);
  let buf;
  try {
    buf = await fetchWithRetry(archiveUrl, {
      retries: 3,
      delayMs: 2000,
      onRetry: (attempt, err) => appendLog(stepId, `Tentative ${attempt} échouée (${err.message}), nouvel essai…\n`),
    });
  } catch (err) {
    appendLog(stepId, `Téléchargement impossible : ${err.message}\n`);
    return { outcome: 'échec', detail: `Archive indisponible (${err.message})` };
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  appendLog(stepId, `SHA256 = ${sha256}\n`);

  appendLog(stepId, `\n5. Mise à jour de manifest.toml et push…\n`);
  const latestManifest = readValidYnhManifest(manifestPath, stepId, appendLog);
  if (!latestManifest.ok) {
    return { outcome: 'échec', detail: latestManifest.detail };
  }
  fs.writeFileSync(manifestPath, updateYnhManifest(latestManifest.content, version, archiveUrl, sha256));

  for (const [cmd, args] of [
    ['git', ['add', 'manifest.toml']],
    ['git', ['commit', '-m', `${project.name} ${version}`]],
  ]) {
    const c = await spawnStreaming(cmd, args, ynhPath, {
      onData: (chunk) => appendLog(stepId, chunk),
      onChild: setActiveChild,
    });
    if (c !== 0) return { outcome: 'échec', detail: `dépôt YunoHost: ${cmd} ${args[0]} en échec` };
  }
  const packageHead = await git(ynhPath, ['rev-parse', 'HEAD']);
  const packageSha = packageHead.stdout.trim();
  if (packageHead.status !== 0 || !validSha(packageSha)) return { outcome: 'échec', detail: deployText(ctx, 'Unconfirmed') };
  const pushed = await spawnStreaming('git', ['push', 'origin', `${packageSha}:refs/heads/${ynhBranch}`], ynhPath, {
    onData: (chunk) => appendLog(stepId, chunk), onChild: setActiveChild,
  });
  if (pushed !== 0) return { outcome: 'échec', detail: 'dépôt YunoHost : git push en échec' };
  check.record.published = { sha: releasedSha, packageSha, tag, at: new Date().toISOString(), source: 'yunohost-package' };
  saveRecord(check.file, check.record);
  if (project.ynhSshHost) return installYnh(project, appName, check, stepId, ctx);

  appendLog(stepId, `\nSur ton serveur YunoHost, lance : sudo yunohost app upgrade ${appName}\n`);
  return { outcome: 'publié', detail: deployText(ctx, 'Manual') };
}
