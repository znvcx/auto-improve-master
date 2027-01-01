import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deploymentStatus } from './deploy.mjs';
import { BRANCH_RE, getGitStatus, workBranch } from './git.mjs';
import { getGithubStatus, githubRepoUrl } from './github.mjs';
import { listPatches } from './patches.mjs';
import { computePassStatsSummary } from './pass-stats.mjs';

const MAX_ISSUE_FAILURES = 6; // doit suivre CONFIG.maxIssueFailures du runner

// Caches mémoire courts pour accélérer l'affichage du tableau de bord (/api/status).
const ghStatusCache = new Map(); // repoPath -> { value, at }
const gitStatusCache = new Map(); // repoPath -> { value, at }
const deploymentCache = new Map(); // `${repoPath}\0${projectId}` -> { value, at }
const statusCaches = [ghStatusCache, gitStatusCache, deploymentCache];
const lastRemoteByProject = new Map(); // projectId -> { gh, deployment }

/** Oublie l'état gardé en mémoire pour un projet (par chemin), ou pour tous les projets si omis. */
export function invalidateProjectStatusCache(target = null) {
  for (const cache of statusCaches) {
    if (!target) {
      cache.clear();
      continue;
    }
    if (cache !== deploymentCache) {
      cache.delete(target);
      continue;
    }
    const prefix = `${target}\0`;
    for (const key of cache.keys()) {
      if (key === target || key.startsWith(prefix)) cache.delete(key);
    }
  }
}

async function cachedStatus(cache, repoPath, { force, cacheTtlMs }, read, keep = () => true) {
  const hit = cache.get(repoPath);
  if (!force && hit) {
    if (hit.promise) return hit.promise;
    if (cacheTtlMs > 0 && Date.now() - hit.at < cacheTtlMs) return hit.value;
  }
  const slot = {};
  cache.set(repoPath, slot);
  const promise = (async () => {
    try {
      const value = await read();
      // Une action d'AIM pendant la lecture a vidé la case : cette réponse est déjà périmée.
      if (cache.get(repoPath) === slot) {
        if (keep(value)) cache.set(repoPath, { value, at: Date.now() });
        else cache.delete(repoPath);
      }
      return value;
    } catch (err) {
      if (cache.get(repoPath) === slot) cache.delete(repoPath);
      throw err;
    }
  })();
  slot.promise = promise;
  return promise;
}

export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const PROJECT_COLORS = ['#38bdf8', '#f87171', '#a78bfa', '#f59e0b', '#34d399', '#f472b6', '#facc15', '#60a5fa'];
const DEFAULT_BASE_HUE = 200; // Bleu ciel, proche de #38bdf8.
const COLOR_SATURATION = 72;
const COLOR_LIGHTNESS = 56;
const PATH_KEYS = ['path', 'ynhPath'];

/** Convertit une couleur hexadécimale (#rgb ou #rrggbb) en teinte HSL [0, 360), ou null si invalide / grise. */
export function hexToHue(hex) {
  if (typeof hex !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return null;
  let hue;
  if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) hue = ((b - r) / d + 2) * 60;
  else hue = ((r - g) / d + 4) * 60;
  return (hue + 360) % 360;
}

/** Convertit une teinte HSL (h en degrés, s et l en %) en couleur hexadécimale #rrggbb. */
export function hslToHex(h, s = COLOR_SATURATION, l = COLOR_LIGHTNESS) {
  const hue = ((h % 360) + 360) % 360;
  const sat = s / 100;
  const lig = l / 100;
  const k = (n) => (n + hue / 30) % 12;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
}

/** Renvoie la plus petite distance circulaire (en degrés) entre deux teintes d'une liste. */
function minHueGap(hues) {
  if (hues.length < 2) return 360;
  const sorted = [...hues].sort((a, b) => a - b);
  let minGap = 360 - sorted[sorted.length - 1] + sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    minGap = Math.min(minGap, sorted[i] - sorted[i - 1]);
  }
  return minGap;
}

/** Choisit une couleur hexadécimale au milieu du plus grand écart de teinte parmi existingColors. */
export function pickDistinctColor(existingColors = []) {
  const hues = existingColors.map(hexToHue).filter((h) => h !== null).sort((a, b) => a - b);
  if (!hues.length) return PROJECT_COLORS[0];
  let bestGap = 360 - hues[hues.length - 1] + hues[0];
  let bestHue = hues[hues.length - 1] + bestGap / 2;
  for (let i = 1; i < hues.length; i++) {
    const gap = hues[i] - hues[i - 1];
    if (gap > bestGap) {
      bestGap = gap;
      bestHue = hues[i - 1] + gap / 2;
    }
  }
  return hslToHex(bestHue);
}

/**
 * Répartit uniformément les teintes de `projects` sur le cercle chromatique (360° / n).
 * Préserve l'ordre relatif des teintes existantes et s'ancre sur la première teinte connue
 * afin de limiter les déplacements visuels.
 */
export function spreadProjectColors(projects) {
  const n = projects.length;
  if (n === 0) return [];
  if (n === 1) {
    const hue = hexToHue(projects[0].color);
    return [{ ...projects[0], color: hue === null ? PROJECT_COLORS[0] : projects[0].color }];
  }
  const withHue = projects.map((p, idx) => ({ p, idx, hue: hexToHue(p.color) }));
  const firstKnown = withHue.find((item) => item.hue !== null);
  const baseHue = firstKnown ? firstKnown.hue : DEFAULT_BASE_HUE;
  const sorted = [...withHue].sort((a, b) => {
    if (a.hue === null && b.hue === null) return a.idx - b.idx;
    if (a.hue === null) return 1;
    if (b.hue === null) return -1;
    const da = (a.hue - baseHue + 360) % 360;
    const db = (b.hue - baseHue + 360) % 360;
    return da !== db ? da - db : a.idx - b.idx;
  });
  const next = projects.map((p) => ({ ...p }));
  const step = 360 / n;
  sorted.forEach((item, rank) => {
    next[item.idx].color = hslToHex(baseHue + rank * step);
  });
  return next;
}

/** Vrai si l'ajout ou l'état actuel produit des teintes nettement trop proches par rapport à l'idéal 360°/n. */
export function shouldRebalanceColors(colors) {
  const hues = colors.map(hexToHue);
  if (hues.length < 2) return false;
  if (hues.some((h) => h === null)) return true;
  const ideal = 360 / hues.length;
  return minHueGap(hues) < ideal * 0.85;
}

/** « ~/x » part du dossier personnel ; un chemin relatif part du dossier de projects.json. */
export function expandPath(p, baseDir) {
  if (typeof p !== 'string' || !p.trim()) return p;
  const s = p.trim();
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(1));
  return path.resolve(baseDir, s);
}

/** Valide une URL web http(s) optionnelle ; renvoie '' si vide ou lève une erreur explicite. */
export function normalizeProjectUrl(raw, where = 'URL du projet') {
  if (raw === undefined || raw === null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`${where} : adresse invalide « ${s} » (http:// ou https:// attendu).`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`${where} : seules les adresses http et https sont acceptées.`);
  }
  return u.href;
}

/** Résout l'URL cliquable d'un projet : champ projet -> Vitrine -> dépôt GitHub. */
export function resolveProjectUrl(project, { vitrineUrls = null, githubUrl = null } = {}) {
  const safe = (val) => {
    try {
      const u = new URL(String(val || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
    } catch {
      return null;
    }
  };
  const direct = safe(project?.url);
  if (direct) return { projectUrl: direct, projectUrlSource: 'project' };
  const fromVitrine = vitrineUrls instanceof Map
    ? safe(vitrineUrls.get(project?.id))
    : safe(vitrineUrls?.[project?.id]);
  if (fromVitrine) return { projectUrl: fromVitrine, projectUrlSource: 'vitrine' };
  const gh = safe(githubUrl);
  if (gh) return { projectUrl: gh, projectUrlSource: 'github' };
  return { projectUrl: null, projectUrlSource: null };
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
    if (project.url !== undefined && project.url !== '') {
      project.url = normalizeProjectUrl(project.url, `${where} (${raw.id})`);
    }
    project.deployType ||= 'none';
    if (project.deployButton !== undefined) project.deployButton = project.deployButton !== false && project.deployButton !== 'false';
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

export async function getProjectStatus(project, deployConfig, options = {}) {
  const {
    fast = false,
    force = false,
    cacheTtlMs = 0,
    includeInterruptedPasses = false,
    passStatsRecentDays = 7,
    vitrineUrls = null,
  } = options;
  const exists = fs.existsSync(project.path);
  if (!exists) {
    return { ...project, exists: false, error: `Dossier introuvable : ${project.path}` };
  }
  if (!fs.existsSync(path.join(project.path, 'scripts', 'auto-improve', 'run.mjs'))) {
    return { ...project, exists: false, error: 'Projet non préparé : Configuration › Projets › Modifier › Enregistrer' };
  }

  const hasLock = fs.existsSync(path.join(project.path, '.auto-improve', 'run.lock'));
  const cachedRemote = lastRemoteByProject.get(project.id) || null;
  const needsDeploy = Boolean(project.deployType && project.deployType !== 'none');

  const cacheOptions = { force, cacheTtlMs };
  const [git, gh, tasks, runState, pkg, deployment] = await Promise.all([
    cachedStatus(gitStatusCache, project.path, cacheOptions, () => getGitStatus(project.path)),
    fast
      ? Promise.resolve(cachedRemote?.gh || { issues: [], prs: [], ghError: null })
      : cachedStatus(ghStatusCache, project.path, cacheOptions, () => getGithubStatus(project.path), (v) => !v.ghError),
    readJsonSafe(path.join(project.path, 'scripts/auto-improve/tasks.json'), []),
    readJsonSafe(path.join(project.path, '.auto-improve/state.json'), { next: 0, history: [] }),
    project.deployType === 'yunohost'
      ? readJsonSafe(path.join(project.path, 'package.json'), null)
      : Promise.resolve(null),
    !needsDeploy
      ? Promise.resolve(null)
      : (fast ? Promise.resolve(cachedRemote?.deployment ?? null)
        : cachedStatus(deploymentCache, `${project.path}\0${project.id}`, cacheOptions, () => deploymentStatus(project, deployConfig))),
  ]);

  if (!fast) {
    lastRemoteByProject.set(project.id, { gh, deployment });
  }
  const remotePending = Boolean(fast && !cachedRemote);

  const profile = await readJsonSafe(path.join(project.path, '.auto-improve/profile.json'), null);
  const skipReason = (t) => (profile?.taches?.[t.id]?.pertinent === false ? profile.taches[t.id].raison || 'sans objet' : null);
  let nextIndex = tasks.length ? (runState.next || 0) % tasks.length : 0;
  for (let n = 0; n < tasks.length && skipReason(tasks[nextIndex]); n++) nextIndex = (nextIndex + 1) % tasks.length;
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
    skipReason: skipReason(t),
    lastRun: lastByTask.get(t.id) || null,
    yield: taskYield((runState.history || []).filter((h) => h.id === t.id)),
  }));

  const openIssues = gh.issues.map((i) => ({ ...i }));
  const autoIssues = openIssues.filter((i) => i.labels?.some((l) => l.name === 'source:auto-improve'));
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

  const passStats = computePassStatsSummary(runState, {
    includeInterrupted: includeInterruptedPasses,
    recentDays: passStatsRecentDays,
  });

  const githubUrl = githubRepoUrl(git.remoteUrl, project.githubRepo);
  const { projectUrl, projectUrlSource } = resolveProjectUrl(project, { vitrineUrls, githubUrl });

  return {
    ...project,
    exists: true,
    workBranch: workBranch(project),
    githubUrl,
    projectUrl,
    projectUrlSource,
    branch: git.branch,
    dirty: git.dirty,
    ahead: git.ahead,
    recentCommits: git.recentCommits,
    tasksCount: tasks.length,
    tasks: enrichedTasks,
    nextTask,
    history: (runState.history || []).slice(-10).reverse(),
    passStats,
    openIssues,
    patches,
    autoIssuesCount: autoIssues.length,
    openPrs: gh.prs,
    ghError: gh.ghError,
    currentVersion: pkg?.version || null,
    deployment,
    remotePending,
    hasLock,
  };
}
