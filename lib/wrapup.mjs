// « Fin de journée » : remettre chaque projet d'aplomb en un clic, toujours dans le même ordre.
//
// Pour chaque projet, sur sa branche de travail :
//   1. récupérer les commits distants (avance rapide seulement)
//   2. mettre à jour le script d'amélioration et le commiter seul
//   3. commiter tes modifications (si tu l'as accepté dans l'aperçu)
//   4. lancer les vérifications du projet (lint, tests) sur ce qui va partir
//   5. pousser
//   6. mettre en production (si tu l'as accepté)
// Une étape en échec arrête le projet, jamais les suivants. Rien n'est forcé : pas de push --force,
// pas de fusion, pas de bascule de branche.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { deployGithubWorkflow, deployYnh } from './deploy.mjs';
import { runAsync, spawnStreaming } from './exec.mjs';
import { workBranch } from './git.mjs';
import { runnerStatus, updateRunner } from './onboard.mjs';

const VERSION_RE = /^\d+\.\d+\.\d+$/;
export const DEFAULT_COMMIT_MESSAGE = 'chore: sauvegarde de fin de journée';

const out = (r) => (r.stderr || r.stdout || '').trim();
const git = (dir, args, opts) => runAsync('git', args, dir, opts);

export function nextPatchVersion(version) {
  const m = String(version || '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '0.1.0';
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Fichiers modifiés tels que git les affiche (« M src/a.js »), et l'empreinte qui permet de voir s'ils ont changé. */
async function dirtyState(dir) {
  const r = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
  const raw = r.status === 0 ? r.stdout.replace(/\r/g, '').trimEnd() : '';
  return { files: raw ? raw.split('\n') : [], fingerprint: raw };
}

/** Où en est la production : yunohost d'après le dernier tag, workflow d'après le dernier déploiement réussi. */
async function deployState(project, branch, head) {
  if (project.deployType === 'yunohost') {
    const current = readJson(path.join(project.path, 'package.json'))?.version || null;
    const tag = await git(project.path, ['describe', '--tags', '--abbrev=0', '--match', 'v*']);
    const lastTag = tag.status === 0 ? tag.stdout.trim() : null;
    const since = lastTag ? await git(project.path, ['rev-list', '--count', `${lastTag}..HEAD`]) : null;
    const pending = since?.status === 0 ? Number(since.stdout.trim()) || 0 : null;
    return {
      type: 'yunohost',
      lastRelease: lastTag,
      pendingCommits: pending,
      upToDate: pending === 0,
      suggestedVersion: nextPatchVersion(current),
      currentVersion: current,
    };
  }
  if (project.deployType === 'github-workflow' && project.workflow) {
    const r = await runAsync(
      'gh',
      ['run', 'list', '--workflow', project.workflow, '--branch', branch, '--status', 'success', '--limit', '1', '--json', 'headSha,createdAt'],
      project.path,
      { timeoutMs: 20000 },
    );
    let last = null;
    try {
      if (r.status === 0) last = JSON.parse(r.stdout || '[]')[0] || null;
    } catch {
      last = null;
    }
    if (r.status !== 0) return { type: 'github-workflow', workflow: project.workflow, unknown: true, note: 'GitHub injoignable : état de la production inconnu' };
    return {
      type: 'github-workflow',
      workflow: project.workflow,
      lastDeployAt: last?.createdAt || null,
      upToDate: Boolean(last && head && last.headSha === head),
    };
  }
  return { type: 'none' };
}

/** Ce que « Fin de journée » ferait pour un projet, sans rien modifier (hormis un git fetch). */
export async function planProject(toolRoot, project) {
  const plan = { id: project.id, name: project.name, color: project.color, branch: workBranch(project), actions: [], blockers: [], notes: [] };
  const dir = project.path;
  if (!dir || !fs.existsSync(dir)) {
    plan.blockers.push(`Dossier introuvable : ${dir}`);
    return plan;
  }
  if (!fs.existsSync(path.join(dir, 'scripts', 'auto-improve', 'run.mjs'))) {
    plan.blockers.push('Projet non préparé : Configuration › Projets › Modifier › Enregistrer.');
    return plan;
  }
  const branch = plan.branch;
  const current = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (current.status !== 0 || current.stdout.trim() !== branch) {
    plan.blockers.push(`Le projet est sur la branche « ${current.stdout.trim() || '?'} » au lieu de « ${branch} » : repasse sur ${branch} toi-même (git checkout ${branch}).`);
    return plan;
  }
  if (fs.existsSync(path.join(dir, '.auto-improve', 'run.lock'))) {
    plan.blockers.push('Un passage est marqué en cours (run.lock) : attends sa fin, ou « Déverrouiller » s’il a planté.');
    return plan;
  }

  const fetch = await git(dir, ['fetch', '--quiet', 'origin', branch], { timeoutMs: 30000 });
  const remote = await git(dir, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`]);
  const hasRemote = remote.status === 0;
  if (fetch.status !== 0) plan.notes.push(`Dépôt distant injoignable (${out(fetch).split('\n')[0] || 'git fetch en échec'}) : rien ne sera poussé.`);
  let ahead = 0;
  let behind = 0;
  if (hasRemote) {
    const lr = await git(dir, ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`]);
    [ahead, behind] = lr.status === 0 ? lr.stdout.trim().split(/\s+/).map(Number) : [0, 0];
  } else {
    const all = await git(dir, ['rev-list', '--count', 'HEAD']);
    ahead = all.status === 0 ? Number(all.stdout.trim()) || 0 : 0;
  }
  const canSync = fetch.status === 0;
  const diverged = ahead > 0 && behind > 0;
  plan.ahead = ahead;
  plan.behind = behind;

  if (canSync && behind > 0 && !diverged) {
    plan.actions.push({ id: 'pull', label: `Récupérer ${behind} commit${behind > 1 ? 's' : ''} du dépôt distant` });
  }
  if (diverged) {
    plan.blockers.push(`Ta branche et origin/${branch} ont divergé (${ahead} commit(s) chez toi, ${behind} sur GitHub) : fais « git pull --rebase » toi-même, puis relance. Le reste se fait quand même en local.`);
  }

  const runner = runnerStatus(toolRoot, dir, project.name);
  if (runner === 'ancien') plan.actions.push({ id: 'runner', label: 'Mettre à jour le script d’amélioration (commit séparé)' });

  const dirty = await dirtyState(dir);
  if (dirty.files.length) {
    plan.actions.push({
      id: 'commit',
      label: `Commiter tes ${dirty.files.length} modification${dirty.files.length > 1 ? 's' : ''}`,
      optional: true,
      files: dirty.files.slice(0, 50),
      more: Math.max(0, dirty.files.length - 50),
      fingerprint: dirty.fingerprint,
      message: DEFAULT_COMMIT_MESSAGE,
    });
  }

  const newCommits = plan.actions.some((a) => a.id === 'runner' || a.id === 'commit');
  const pushable = canSync && !diverged && (ahead > 0 || newCommits);
  const config = readJson(path.join(dir, 'scripts', 'auto-improve', 'config.json')) || {};
  const checks = Array.isArray(config.checks) ? config.checks : [];
  if (pushable && checks.length) {
    plan.actions.push({ id: 'checks', label: `Vérifier avant d’envoyer : ${checks.map((c) => c.label).join(', ')}` });
  }
  if (pushable) {
    plan.actions.push({ id: 'push', label: `Pousser sur origin/${branch}${ahead ? ` (${ahead} commit${ahead > 1 ? 's' : ''} en attente${newCommits ? ', plus ceux ci-dessus' : ''})` : ''}` });
  }

  if (project.deployType && project.deployType !== 'none' && canSync && !diverged) {
    const head = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
    const prod = await deployState(project, branch, head);
    const needed = newCommits || behind > 0 || (prod.unknown ? false : !prod.upToDate);
    const label = prod.type === 'yunohost' ? 'Mettre en production (release + YunoHost)' : `Mettre en production (workflow ${prod.workflow})`;
    plan.actions.push({
      id: 'deploy',
      label,
      optional: true,
      recommended: needed,
      prod,
      ...(prod.type === 'yunohost' ? { version: prod.suggestedVersion } : {}),
    });
    if (prod.note) plan.notes.push(prod.note);
  }
  return plan;
}

export async function planWrapup(toolRoot, projects) {
  return Promise.all(projects.map((p) => planProject(toolRoot, p).catch((err) => ({
    id: p.id, name: p.name, color: p.color, actions: [], notes: [], blockers: [`Analyse impossible : ${err.message}`],
  }))));
}

/** Fichiers à vérifier : ceux touchés par les commits qui vont partir. */
async function filesToSend(dir, branch) {
  const remote = await git(dir, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`]);
  if (remote.status !== 0) return null;
  const r = await git(dir, ['diff', '--name-only', '--diff-filter=d', `origin/${branch}..HEAD`]);
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

function runShell(command, cwd, { onData, onChild }) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    onChild?.(child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => onData(c));
    child.stderr.on('data', (c) => onData(c));
    child.on('error', (err) => {
      onData(`\n${err.message}\n`);
      onChild?.(null);
      resolve(1);
    });
    child.on('close', (code) => {
      onChild?.(null);
      resolve(code ?? 1);
    });
  });
}

async function runChecks(project, log, ctx) {
  const config = readJson(path.join(project.path, 'scripts', 'auto-improve', 'config.json')) || {};
  const files = await filesToSend(project.path, workBranch(project));
  for (const check of config.checks || []) {
    if (ctx.shouldStop()) return 'arrêt demandé';
    log(`  › ${check.label}\n`);
    if (check.kind === 'js-lint' || check.kind === 'php-lint') {
      const re = check.kind === 'js-lint' ? /\.(m?js|cjs)$/ : /\.php$/;
      const list = (files || []).filter((f) => re.test(f) && fs.existsSync(path.join(project.path, f)));
      for (const f of list) {
        const [cmd, args] = check.kind === 'js-lint' ? [process.execPath, ['--check', f]] : ['php', ['-l', f]];
        const r = await runAsync(cmd, args, project.path, { timeoutMs: 60000 });
        if (r.status !== 0) {
          log(`${out(r)}\n`);
          return `${check.label} : ${f}`;
        }
      }
      log(`    ${list.length} fichier(s) vérifié(s)\n`);
      continue;
    }
    if (!check.command) continue;
    const code = await runShell(check.command, project.path, { onData: log, onChild: ctx.setActiveChild });
    if (code !== 0) return check.label;
  }
  return null;
}

/**
 * Exécute le plan d'un projet. `choice` : { commit, message, fingerprint, deploy, version }.
 * Le plan est recalculé : seul ce qui est encore vrai est fait.
 */
export async function runWrapupProject(toolRoot, project, choice, stepId, ctx) {
  const log = (t) => ctx.appendLog(stepId, t);
  const dir = project.path;
  const branch = workBranch(project);
  const plan = await planProject(toolRoot, project);
  const done = [];
  const skipped = [];
  const fail = (detail) => {
    log(`\n✗ ${detail}\n`);
    return { outcome: 'échec', detail: done.length ? `${done.join(', ')} ; puis échec : ${detail}` : detail };
  };

  for (const b of plan.blockers) log(`⚠ ${b}\n`);
  for (const n of plan.notes) log(`ℹ ${n}\n`);
  if (!plan.actions.length) {
    if (plan.blockers.length) return { outcome: 'échec', detail: plan.blockers[0] };
    log('Rien à faire : tout est déjà à jour.\n');
    return { outcome: 'rien à faire', detail: 'Déjà à jour' };
  }

  for (const action of plan.actions) {
    if (ctx.shouldStop()) {
      log('\nArrêt demandé : la suite n’est pas faite.\n');
      return { outcome: 'annulé', detail: done.length ? `${done.join(', ')} ; arrêté ensuite` : 'Arrêté' };
    }
    log(`\n— ${action.label}\n`);

    if (action.id === 'pull') {
      const r = await spawnStreaming('git', ['pull', '--ff-only', 'origin', branch], dir, { onData: log, onChild: ctx.setActiveChild });
      if (r !== 0) return fail('récupération des commits distants impossible (git pull --ff-only)');
      done.push('à jour avec GitHub');
    } else if (action.id === 'runner') {
      updateRunner(toolRoot, dir, project.name);
      const r = await git(dir, ['commit', '--only', '-m', 'chore(auto-improve): met à jour le script d’amélioration', '--', 'scripts/auto-improve/run.mjs']);
      if (r.status !== 0) return fail(`commit du script impossible : ${out(r)}`);
      done.push('script mis à jour');
    } else if (action.id === 'commit') {
      if (!choice.commit) {
        log('Laissé de côté à ta demande : tes modifications restent en place, non commitées.\n');
        skipped.push('modifications non commitées');
        continue;
      }
      const now = await dirtyState(dir);
      if (now.fingerprint !== choice.fingerprint) {
        log('Les fichiers ont changé depuis l’aperçu : rien n’est commité, pour ne pas emporter ce que tu n’as pas vu.\n');
        skipped.push('modifications non commitées (changées depuis l’aperçu)');
        continue;
      }
      const message = String(choice.message || '').trim() || DEFAULT_COMMIT_MESSAGE;
      const add = await git(dir, ['add', '-A']);
      if (add.status !== 0) return fail(`git add : ${out(add)}`);
      const r = await git(dir, ['commit', '-m', message]);
      if (r.status !== 0) return fail(`commit impossible : ${out(r)}`);
      log(`${r.stdout.trim().split('\n')[0]}\n`);
      done.push('modifications commitées');
    } else if (action.id === 'checks') {
      const failed = await runChecks(project, log, ctx);
      if (failed) return fail(`vérification en échec (${failed}) : rien n’est poussé ni déployé, corrige d’abord`);
      done.push('vérifications OK');
    } else if (action.id === 'push') {
      const ahead = await git(dir, ['rev-list', '--count', `origin/${branch}..HEAD`]);
      if (ahead.status === 0 && Number(ahead.stdout.trim()) === 0) {
        log('Plus rien à pousser.\n');
        continue;
      }
      const r = await spawnStreaming('git', ['push', 'origin', branch], dir, { onData: log, onChild: ctx.setActiveChild });
      if (r !== 0) return fail('git push en échec');
      done.push('poussé');
    } else if (action.id === 'deploy') {
      if (!choice.deploy) {
        log('Pas de mise en production cette fois.\n');
        continue;
      }
      if (skipped.length) {
        // Des modifications non commitées feraient échouer (ou fausser) la release.
        log('Mise en production sautée : des modifications ne sont pas commitées.\n');
        skipped.push('mise en production');
        continue;
      }
      let res;
      if (project.deployType === 'yunohost') {
        const version = String(choice.version || '').trim().replace(/^v/, '');
        if (!VERSION_RE.test(version)) return fail(`version invalide « ${version} » (format X.Y.Z)`);
        res = await deployYnh(project, version, stepId, ctx);
      } else {
        res = await deployGithubWorkflow(project, stepId, ctx);
      }
      if (res.outcome === 'échec') return fail(`mise en production : ${res.detail}`);
      done.push('en production');
    }
  }

  const blocked = plan.blockers.length ? ` ; à faire toi-même : ${plan.blockers[0]}` : '';
  const left = skipped.length ? ` ; laissé de côté : ${skipped.join(', ')}` : '';
  return {
    outcome: skipped.length || plan.blockers.length ? 'partiel' : 'terminé',
    detail: `${done.join(', ') || 'rien de fait'}${left}${blocked}`,
  };
}
