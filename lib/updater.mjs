import fs from 'node:fs';
import path from 'node:path';
import { runAsync } from './exec.mjs';

/**
 * Vérifie si l'installation locale de Auto-Improve Master (dépôt git)
 * est en retard par rapport à `origin/main` sur GitHub.
 */
export async function checkToolUpdate(rootDir, { fetchRemote = true, runner = runAsync } = {}) {
  if (!fs.existsSync(path.join(rootDir, '.git'))) {
    return {
      supported: false,
      reason: 'Installation hors dépôt Git : mise à jour automatique indisponible.',
      checkedAt: new Date().toISOString(),
    };
  }

  const branchRes = await runner('git', ['rev-parse', '--abbrev-ref', 'HEAD'], rootDir);
  if (branchRes.status !== 0) {
    return {
      supported: false,
      error: (branchRes.stderr || branchRes.stdout || 'Impossible de lire la branche git.').trim(),
      checkedAt: new Date().toISOString(),
    };
  }
  const branch = branchRes.stdout.trim();

  const remoteRes = await runner('git', ['remote', 'get-url', 'origin'], rootDir);
  if (remoteRes.status !== 0) {
    return {
      supported: false,
      reason: 'Aucun dépôt distant « origin » configuré.',
      checkedAt: new Date().toISOString(),
    };
  }

  if (fetchRemote) {
    const fetchRes = await runner('git', ['fetch', 'origin', '--quiet'], rootDir, { timeoutMs: 20_000 });
    if (fetchRes.status !== 0) {
      return {
        supported: true,
        branch,
        error: (fetchRes.stderr || fetchRes.stdout || 'Impossible de joindre GitHub (git fetch).').trim(),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  const targetRef = 'origin/main';
  const [localShaRes, remoteShaRes, behindRes, aheadRes, statusRes] = await Promise.all([
    runner('git', ['rev-parse', '--short', 'HEAD'], rootDir),
    runner('git', ['rev-parse', '--short', targetRef], rootDir),
    runner('git', ['rev-list', '--count', `HEAD..${targetRef}`], rootDir),
    runner('git', ['rev-list', '--count', `${targetRef}..HEAD`], rootDir),
    runner('git', ['status', '--porcelain', '--untracked-files=no'], rootDir),
  ]);

  if (remoteShaRes.status !== 0) {
    return {
      supported: true,
      branch,
      error: `Branche distante ${targetRef} introuvable.`,
      checkedAt: new Date().toISOString(),
    };
  }

  const behind = Number.parseInt(behindRes.stdout.trim(), 10) || 0;
  const ahead = Number.parseInt(aheadRes.stdout.trim(), 10) || 0;
  const dirty = Boolean(statusRes.stdout.trim());

  let commits = [];
  if (behind > 0) {
    const logRes = await runner('git', ['log', '--oneline', '-n', '10', `HEAD..${targetRef}`], rootDir);
    if (logRes.status === 0) {
      commits = logRes.stdout.trim().split('\n').filter(Boolean);
    }
  }

  return {
    supported: true,
    branch,
    localSha: localShaRes.stdout.trim(),
    remoteSha: remoteShaRes.stdout.trim(),
    behind,
    ahead,
    dirty,
    commits,
    canUpdate: behind > 0 && !dirty && ahead === 0 && branch === 'main',
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Applique la mise à jour via `git pull --ff-only origin main`.
 */
export async function applyToolUpdate(rootDir, { runner = runAsync } = {}) {
  const check = await checkToolUpdate(rootDir, { fetchRemote: true, runner });
  if (!check.supported) {
    throw new Error(check.error || check.reason || 'Mise à jour automatique indisponible.');
  }
  if (check.error) {
    throw new Error(check.error);
  }
  if (check.branch !== 'main') {
    throw new Error(`Branche active « ${check.branch} » au lieu de « main » : mise à jour annulée par sécurité.`);
  }
  if (check.dirty) {
    throw new Error('Des modifications locales non commitées existent dans le dépôt de l’outil.');
  }
  if (check.ahead > 0) {
    throw new Error('La branche locale contient des commits non poussés : mets à jour manuellement.');
  }
  if (check.behind === 0) {
    return { ok: true, updated: false, message: 'L’outil est déjà à jour.', localSha: check.localSha };
  }

  const pullRes = await runner('git', ['pull', '--ff-only', 'origin', 'main'], rootDir, { timeoutMs: 30_000 });
  if (pullRes.status !== 0) {
    throw new Error((pullRes.stderr || pullRes.stdout || 'Échec de git pull --ff-only.').trim());
  }

  const newShaRes = await runner('git', ['rev-parse', '--short', 'HEAD'], rootDir);
  const syncCheckRes = await runner(process.execPath, ['scripts/sync-runners.mjs', '--check'], rootDir);
  const outdatedRunners = syncCheckRes.status !== 0;

  return {
    ok: true,
    updated: true,
    localSha: newShaRes.stdout.trim(),
    output: (pullRes.stdout || '').trim(),
    outdatedRunners,
  };
}
