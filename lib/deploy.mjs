import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runAsync, spawnStreaming } from './exec.mjs';
import { ensureWorkBranch, getHeadSha, workBranch } from './git.mjs';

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

export function selectWorkflowRun(runs, headSha, excludeRunIds = null) {
  if (!Array.isArray(runs) || !runs.length) return null;
  const candidates = excludeRunIds?.size
    ? runs.filter((r) => !excludeRunIds.has(r.databaseId))
    : runs;
  if (!candidates.length) return null;
  if (headSha) {
    return candidates.find((r) => r.headSha === headSha) || null;
  }
  return candidates[0];
}

async function findWorkflowRun(
  projectPath,
  workflow,
  headSha,
  { maxAttempts = 8, intervalMs = 2500, excludeRunIds = null } = {},
) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    const listRes = await runAsync(
      'gh',
      ['run', 'list', '--workflow', workflow, '--limit', '5', '--json', 'databaseId,status,url,headSha'],
      projectPath,
      { timeoutMs: 15000 },
    );
    if (listRes.status !== 0) continue;
    let runs = [];
    try {
      runs = JSON.parse(listRes.stdout || '[]');
    } catch {
      continue;
    }
    const match = selectWorkflowRun(runs, headSha, excludeRunIds);
    if (match) return match;
  }
  return null;
}

export async function deployGithubWorkflow(project, stepId, { appendLog, setActiveChild }) {
  // Un projects.json édité à la main peut oublier « workflow » : sans ce garde-fou, gh recevrait « undefined » en argument.
  if (typeof project.workflow !== 'string' || !project.workflow.trim()) {
    appendLog(stepId, 'Erreur : aucun fichier de workflow configuré (« workflow », ex. deploy.yml).\n');
    return { outcome: 'échec', detail: 'Workflow GitHub Actions non configuré' };
  }
  const branch = workBranch(project);
  const branchCheck = await ensureWorkBranch(project.path, { autoCheckout: false, branch });
  if (!branchCheck.ok) {
    appendLog(stepId, `Erreur : ${branchCheck.error}\n`);
    return { outcome: 'échec', detail: branchCheck.error };
  }

  let aheadRes = await runAsync('git', ['rev-list', '--count', '@{u}..HEAD'], project.path);
  if (aheadRes.status !== 0) {
    aheadRes = await runAsync('git', ['rev-list', '--count', `origin/${branch}..HEAD`], project.path);
  }
  if (aheadRes.status !== 0) {
    const error = (aheadRes.stderr || aheadRes.stdout || `impossible de comparer avec origin/${branch}`).trim();
    appendLog(stepId, `Impossible de déterminer les commits à pousser : ${error}\n`);
    return { outcome: 'échec', detail: `Comptage des commits en avance impossible : ${error}` };
  }
  const ahead = Number(aheadRes.stdout.trim()) || 0;
  const excludeRunIds = new Set();
  const preRunsRes = await runAsync(
    'gh',
    ['run', 'list', '--workflow', project.workflow, '--limit', '10', '--json', 'databaseId'],
    project.path,
    { timeoutMs: 15000 },
  );
  if (preRunsRes.status === 0) {
    try {
      for (const r of JSON.parse(preRunsRes.stdout || '[]')) {
        if (r?.databaseId != null) excludeRunIds.add(r.databaseId);
      }
    } catch {
      // Ignore un JSON invalide et poursuit sans exclusion.
    }
  }

  if (ahead > 0) {
    appendLog(stepId, `1. Push de ${ahead} commit(s) sur origin/${branch}…\n`);
    const pushCode = await spawnStreaming('git', ['push', 'origin', branch], project.path, {
      onData: (c) => appendLog(stepId, c),
      onChild: setActiveChild,
    });
    if (pushCode !== 0) return { outcome: 'échec', detail: 'git push en échec' };
  } else {
    appendLog(stepId, '1. Aucun commit local à pousser.\n');
  }

  // Le workflow part de la tête distante, qui peut être en avance sur la copie locale.
  const remote = await runAsync('git', ['ls-remote', 'origin', `refs/heads/${branch}`], project.path, { timeoutMs: 15000 });
  const headSha = (remote.status === 0 && remote.stdout.trim().split(/\s+/)[0]) || (await getHeadSha(project.path));

  appendLog(stepId, `Lancement du workflow ${project.workflow} sur ${branch}…\n`);
  const wfCode = await spawnStreaming('gh', ['workflow', 'run', project.workflow, '--ref', branch], project.path, {
    onData: (c) => appendLog(stepId, c),
    onChild: setActiveChild,
  });
  if (wfCode !== 0) return { outcome: 'échec', detail: 'gh workflow run en échec' };

  appendLog(stepId, `\n2. Attente du démarrage du workflow ${project.workflow}${headSha ? ` (${headSha.slice(0, 7)})` : ''}…\n`);
  const run = await findWorkflowRun(project.path, project.workflow, headSha, { excludeRunIds });
  if (!run) {
    return { outcome: 'échec', detail: 'Aucun run GitHub Actions correspondant trouvé' };
  }

  appendLog(stepId, `Suivi du run #${run.databaseId} (${run.url})…\n\n`);
  const watchCode = await spawnStreaming('gh', ['run', 'watch', String(run.databaseId), '--exit-status'], project.path, {
    onData: (c) => appendLog(stepId, c),
    onChild: setActiveChild,
  });
  return {
    outcome: watchCode === 0 ? 'déployé' : 'échec',
    detail: watchCode === 0 ? `Workflow ${project.workflow} réussi` : `Workflow ${project.workflow} en échec`,
  };
}

export async function deployYnh(project, version, stepId, { appendLog, setActiveChild }) {
  const tag = `v${version}`;
  const ynhPath = project.ynhPath;
  const appName = project.ynhAppName || project.id;

  if (!/^[a-z0-9_-]+$/i.test(appName)) {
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

  appendLog(stepId, `\n2. Passage à la version ${version}, commit et tag ${tag}…\n`);
  const versionFiles = await bumpVersion(project.path, version);
  appendLog(stepId, `Fichiers mis à jour : ${versionFiles.join(', ')}\n`);

  for (const [cmd, args] of [
    ['git', ['add', ...versionFiles]],
    ['git', ['commit', '-m', `chore: release ${tag}`, '--only', '--', ...versionFiles]],
    ['git', ['tag', tag]],
    ['git', ['push', 'origin', branch, tag]],
  ]) {
    const c = await spawnStreaming(cmd, args, project.path, {
      onData: (chunk) => appendLog(stepId, chunk),
      onChild: setActiveChild,
    });
    if (c !== 0) return { outcome: 'échec', detail: `${cmd} ${args.join(' ')} en échec` };
  }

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
    ['git', ['push', 'origin', ynhBranch]],
  ]) {
    const c = await spawnStreaming(cmd, args, ynhPath, {
      onData: (chunk) => appendLog(stepId, chunk),
      onChild: setActiveChild,
    });
    if (c !== 0) return { outcome: 'échec', detail: `dépôt YunoHost: ${cmd} ${args[0]} en échec` };
  }

  if (project.ynhSshHost) {
    if (project.ynhRepoUrl && !YNH_REPO_URL_RE.test(project.ynhRepoUrl)) {
      return { outcome: 'échec', detail: 'ynhRepoUrl invalide' };
    }
    appendLog(stepId, `\n6. Mise à jour de ${project.name} sur YunoHost (${project.ynhSshHost})…\n`);
    const upgradeCmd = project.ynhRepoUrl
      ? `sudo -n /usr/bin/yunohost app upgrade ${appName} -u '${project.ynhRepoUrl}'`
      : `sudo -n /usr/bin/yunohost app upgrade ${appName}`;
    const sshCode = await spawnStreaming(
      'ssh',
      ['-o', 'BatchMode=yes', '--', project.ynhSshHost, upgradeCmd],
      project.path,
      {
        onData: (c) => appendLog(stepId, c),
        onChild: setActiveChild,
      },
    );
    if (sshCode !== 0) return { outcome: 'échec', detail: `${tag} publiée, mais yunohost app upgrade en échec` };
    appendLog(stepId, `\nRelease ${tag} publiée, manifest YunoHost à jour et ${project.name} mis à jour sur YunoHost !\n`);
    return { outcome: 'déployé', detail: `${tag} publiée + YunoHost à jour` };
  }

  appendLog(stepId, `\n6. Release ${tag} publiée et manifest YunoHost mis à jour !\nSur ton serveur YunoHost, lance : sudo yunohost app upgrade ${appName}\n`);
  return { outcome: 'déployé', detail: `${tag} publiée + manifest YunoHost à jour` };
}
