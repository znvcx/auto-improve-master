import { runAsync } from './exec.mjs';

/** Nom de branche sûr pour git (pas d'option déguisée, pas de « .. », pas d'espaces). */
export const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[\w.\/-]{1,100}(?<![./])$/;

/** Branche de travail d'un projet : « branch » dans projects.json, sinon main. */
export function workBranch(project) {
  return project?.branch || 'main';
}

/** Valide un message de commit avant l'indexation (refuse les caractères nuls rejetés par Node.js). */
export function validateCommitMessage(message, fallback) {
  const raw = String(message ?? '');
  if (raw.includes('\0')) {
    return { ok: false, error: 'Message de commit invalide (caractère nul interdit).' };
  }
  return { ok: true, message: raw.trim() || fallback };
}

/**
 * Vérifie que le dépôt est sur sa branche de travail ; avec autoCheckout, y bascule si l'arbre est propre.
 * `branch` vaut main par défaut.
 */
export async function ensureWorkBranch(repoPath, { autoCheckout = false, branch = 'main' } = {}) {
  if (!BRANCH_RE.test(branch)) {
    return { ok: false, branch: '?', error: `Nom de branche invalide : "${branch}".` };
  }
  const branchRes = await runAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath);
  if (branchRes.status !== 0) {
    return { ok: false, branch: '?', error: 'Impossible de déterminer la branche git courante.' };
  }
  const current = branchRes.stdout.trim();
  if (current === branch) {
    return { ok: true, branch, switched: false };
  }
  if (!autoCheckout) {
    return {
      ok: false,
      branch: current,
      error: `Branche active "${current}" au lieu de "${branch}". Toutes les modifications doivent se faire sur "${branch}" (modifiable dans Configuration).`,
    };
  }
  const statusRes = await runAsync('git', ['status', '--porcelain'], repoPath);
  if (statusRes.status !== 0 || statusRes.stdout.trim()) {
    return {
      ok: false,
      branch: current,
      error: `Branche active "${current}" avec des modifications locales : impossible de basculer automatiquement sur "${branch}".`,
    };
  }
  const coRes = await runAsync('git', ['checkout', branch, '--'], repoPath);
  if (coRes.status !== 0) {
    return {
      ok: false,
      branch: current,
      error: `Impossible de basculer de "${current}" vers "${branch}" : ${(coRes.stderr || coRes.stdout || '').trim()}`,
    };
  }
  const verifyRes = await runAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath);
  if (verifyRes.status !== 0 || verifyRes.stdout.trim() !== branch) {
    return {
      ok: false,
      branch: verifyRes.stdout.trim() || '?',
      error: `Échec de vérification de la branche "${branch}" après checkout.`,
    };
  }
  return { ok: true, branch, switched: true, previousBranch: current };
}

/** Ancien nom, conservé pour les appels existants. */
export const ensureMainBranch = ensureWorkBranch;

/** Branches locales du dépôt (la courante en tête), et la branche par défaut du dépôt distant si connue. */
export async function listBranches(repoPath) {
  const [localRes, headRes, remoteHeadRes] = await Promise.all([
    runAsync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repoPath),
    runAsync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], repoPath),
    runAsync('git', ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], repoPath),
  ]);
  const current = headRes.status === 0 ? headRes.stdout.trim() : '';
  const local = localRes.status === 0 ? localRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  // Dépôt sans commit : la branche courante n'existe pas encore comme référence.
  if (current && !local.includes(current)) local.unshift(current);
  const remoteDefault = remoteHeadRes.status === 0 ? remoteHeadRes.stdout.trim().replace(/^origin\//, '') : '';
  return { current, local, remoteDefault };
}

export async function getGitStatus(repoPath) {
  const [branchRes, statusRes, aheadRes, logRes, remoteRes] = await Promise.all([
    runAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath),
    runAsync('git', ['status', '--porcelain'], repoPath),
    runAsync('git', ['rev-list', '--count', '@{u}..HEAD'], repoPath),
    runAsync('git', ['log', '-n', '5', '--oneline'], repoPath),
    runAsync('git', ['remote', 'get-url', 'origin'], repoPath),
  ]);

  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : '?';
  const dirty = statusRes.status === 0 ? statusRes.stdout.trim().length > 0 : false;
  const ahead = aheadRes.status === 0 ? Number(aheadRes.stdout.trim()) || 0 : 0;
  const recentCommits = logRes.status === 0 ? logRes.stdout.trim().split('\n').filter(Boolean) : [];
  const remoteUrl = remoteRes.status === 0 ? remoteRes.stdout.trim() : '';

  return { branch, dirty, ahead, recentCommits, remoteUrl };
}

export async function getHeadSha(repoPath) {
  const res = await runAsync('git', ['rev-parse', 'HEAD'], repoPath);
  return res.status === 0 ? res.stdout.trim() : null;
}
