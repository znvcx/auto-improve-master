import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BRANCH_RE, getGitStatus, workBranch } from './git.mjs';
import { getGithubStatus, githubRepoUrl } from './github.mjs';
import { listPatches } from './patches.mjs';

const MAX_ISSUE_FAILURES = 6; // doit suivre CONFIG.maxIssueFailures du runner

export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const PROJECT_COLORS = ['#38bdf8', '#f87171', '#a78bfa', '#f59e0b', '#34d399', '#f472b6', '#facc15', '#60a5fa'];
const PATH_KEYS = ['path', 'ynhPath'];

/** « ~/x » part du dossier personnel ; un chemin relatif part du dossier de projects.json. */
export function expandPath(p, baseDir) {
  if (typeof p !== 'string' || !p.trim()) return p;
  const s = p.trim();
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(1));
  return path.resolve(baseDir, s);
}

/** Valide et complète les entrées de projects.json (lève une erreur lisible au premier problème). */
export function normalizeProjects(list, baseDir) {
  if (!Array.isArray(list)) throw new Error('projects.json doit contenir une liste de projets ([ … ]).');
  const seen = new Set();
  return list.map((raw, i) => {
    const where = `projects.json, projet n° ${i + 1}`;
    if (!raw || typeof raw !== 'object') throw new Error(`${where} : objet attendu.`);
    if (!PROJECT_ID_RE.test(raw.id || '')) throw new Error(`${where} : « id » manquant ou invalide (lettres, chiffres, - et _).`);
    if (seen.has(raw.id)) throw new Error(`${where} : l'id « ${raw.id} » est déjà utilisé.`);
    seen.add(raw.id);
    if (typeof raw.path !== 'string' || !raw.path.trim()) throw new Error(`${where} (${raw.id}) : « path » manquant.`);
    const project = { ...raw, name: raw.name || raw.id, color: raw.color || PROJECT_COLORS[i % PROJECT_COLORS.length] };
    for (const key of PATH_KEYS) if (project[key]) project[key] = expandPath(project[key], baseDir);
    project.deployType ||= 'none';
    project.branch ||= 'main';
    for (const key of ['branch', 'ynhBranch']) {
      if (project[key] !== undefined && !BRANCH_RE.test(project[key])) throw new Error(`${where} (${raw.id}) : nom de branche invalide « ${project[key]} ».`);
    }
    return project;
  });
}

/** Lit projects.json ; un fichier absent donne une liste vide (premier lancement). */
export function loadProjects(projectsFile) {
  if (!fs.existsSync(projectsFile)) return [];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  } catch (err) {
    throw new Error(`projects.json illisible : ${err.message}`);
  }
  return normalizeProjects(data, path.dirname(projectsFile));
}

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export async function removeRunLock(projectPath) {
  const lockPath = path.join(projectPath, '.auto-improve', 'run.lock');
  try {
    await fsp.unlink(lockPath);
    return { ok: true, existed: true };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { ok: true, existed: false };
    }
    throw err;
  }
}

/** Rendement d'une tâche d'après les passages conservés dans state.json. */
export function taskYield(entries) {
  return {
    runs: entries.length,
    commits: entries.filter((h) => h.outcome === 'commit').length,
    tokens: entries.reduce((n, h) => n + (Number(h.tokens) || 0), 0),
  };
}

export async function getProjectStatus(project) {
  const exists = fs.existsSync(project.path);
  if (!exists) {
    return { ...project, exists: false, error: `Dossier introuvable : ${project.path}` };
  }
  if (!fs.existsSync(path.join(project.path, 'scripts', 'auto-improve', 'run.mjs'))) {
    return { ...project, exists: false, error: 'Projet non préparé : Configuration › Projets › Modifier › Enregistrer' };
  }

  const hasLock = fs.existsSync(path.join(project.path, '.auto-improve', 'run.lock'));

  const [git, gh, tasks, runState, pkg] = await Promise.all([
    getGitStatus(project.path),
    getGithubStatus(project.path),
    readJsonSafe(path.join(project.path, 'scripts/auto-improve/tasks.json'), []),
    readJsonSafe(path.join(project.path, '.auto-improve/state.json'), { next: 0, history: [] }),
    project.deployType === 'yunohost'
      ? readJsonSafe(path.join(project.path, 'package.json'), null)
      : Promise.resolve(null),
  ]);

  const nextIndex = tasks.length ? (runState.next || 0) % tasks.length : 0;
  const nextTask = tasks.length ? tasks[nextIndex] : null;
  const lastByTask = new Map();
  for (const h of runState.history || []) {
    lastByTask.set(h.id, h);
  }
  const patches = await listPatches(project.path);
  const enrichedTasks = tasks.map((t, idx) => ({
    ...t,
    index: idx + 1,
    isNext: idx === nextIndex,
    lastRun: lastByTask.get(t.id) || null,
    yield: taskYield((runState.history || []).filter((h) => h.id === t.id)),
  }));

  const autoIssues = gh.issues.filter((i) => i.labels?.some((l) => l.name === 'source:auto-improve'));
  // Une issue déjà tentée n'est plus reprise automatiquement : l'interface doit le dire.
  for (const issue of autoIssues) {
    const last = lastByTask.get(`issue-${issue.number}`);
    // Une issue seulement coupée en route sera reprise : rien à signaler.
    const cuts = (runState.history || []).filter((h) => h.id === last?.id && h.interrupted && !h.quota).length;
    // Un échec n'est pas définitif : l'issue est reprise avec plus de moyens jusqu'à maxIssueFailures échecs d'affilée.
    let failures = 0;
    for (const h of runState.history || []) {
      if (h.id !== last?.id || h.quota || h.waiting || h.interrupted) continue;
      failures = h.outcome === 'échec' ? failures + 1 : 0;
    }
    const retrying = last && !last.interrupted && last.outcome === 'échec' && failures < MAX_ISSUE_FAILURES;
    if (retrying) issue.retrying = { failures, max: MAX_ISSUE_FAILURES, detail: last.detail || '' };
    else if (last && (!last.interrupted || cuts >= 3)) issue.tried = { ...last, patchId: patches.find((p) => p.issue === issue.number)?.id || null };
  }

  return {
    ...project,
    exists: true,
    workBranch: workBranch(project),
    githubUrl: githubRepoUrl(git.remoteUrl, project.githubRepo),
    branch: git.branch,
    dirty: git.dirty,
    ahead: git.ahead,
    recentCommits: git.recentCommits,
    tasksCount: tasks.length,
    tasks: enrichedTasks,
    nextTask,
    history: (runState.history || []).slice(-10).reverse(),
    openIssues: gh.issues,
    patches,
    autoIssuesCount: autoIssues.length,
    openPrs: gh.prs,
    ghError: gh.ghError,
    currentVersion: pkg?.version || null,
    hasLock,
  };
}
