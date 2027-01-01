// Routes /api/setup/* de l'assistant de configuration.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAdminAccess } from './app-config-routes.mjs';
import { BRANCH_RE, listBranches } from './git.mjs';
import {
  commitPreparedFiles, freeId, isGitRepo, prepareProjectFiles, removeProjectEntry, runnerStatus, spreadProjectColorsFile, updateRunner, upsertProjectEntry, validateProjectEntry,
} from './onboard.mjs';
import { loadProjects, pickDistinctColor } from './projects.mjs';
import { browseFolder, checkPrerequisites, claudeTrustStatus, inspectProject, readEnvSummary, testSshConnection, writeEnvValues } from './setup.mjs';

const PREREQ_TTL_MS = 60_000;
let prereqCache = null;
let activeSetupWrites = 0;

async function prerequisites(force) {
  if (force || !prereqCache || Date.now() - prereqCache.at > PREREQ_TTL_MS) {
    prereqCache = { at: Date.now(), items: await checkPrerequisites() };
  }
  return prereqCache.items;
}

async function projectSummaries(ctx) {
  const projects = loadProjects(ctx.projectsFile);
  return Promise.all(projects.map(async (p) => {
    const exists = fs.existsSync(p.path);
    const branches = exists ? await listBranches(p.path) : { current: '' };
    return {
      ...p,
      exists,
      currentBranch: branches.current,
      runner: exists ? runnerStatus(ctx.toolRoot, p.path, p.name) : 'absent',
      claudeTrusted: exists ? claudeTrustStatus(p.path) : null,
    };
  }));
}

function absolute(dir) {
  const s = String(dir || '').trim().replace(/^"(.*)"$/, '$1');
  if (!s) throw new Error('Indique un dossier.');
  const expanded = s === '~' || s.startsWith('~/') || s.startsWith('~\\') ? path.join(os.homedir(), s.slice(1)) : s;
  if (!path.isAbsolute(expanded)) throw new Error('Indique un chemin complet, par exemple C:\\Users\\toi\\projets\\site ou ~/projets/site.');
  return path.resolve(expanded);
}

/** Enregistre (ajout ou modification) un projet : fichiers du projet, projects.json, commit facultatif. */
async function saveProject(ctx, body) {
  const update = body.mode === 'edit';
  let dir;
  let id;
  if (update) {
    const current = loadProjects(ctx.projectsFile).find((p) => p.id === body.id);
    if (!current) throw new Error('Projet introuvable.');
    ({ path: dir, id } = current);
    if (!fs.existsSync(dir)) throw new Error(`Dossier introuvable : ${dir}`);
  } else {
    dir = absolute(body.path);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`Dossier introuvable : ${dir}`);
  }
  const entry = body.entry || {};
  const name = String(entry.name || '').trim() || path.basename(dir);
  const branch = String(entry.branch || '').trim() || 'main';
  if (!BRANCH_RE.test(branch)) throw new Error(`Nom de branche invalide : ${branch}`);
  if (!update) id = String(body.id || '').trim() || freeId(ctx.projectsFile, name);
  validateProjectEntry(ctx.projectsFile, { ...entry, id, path: dir, name, branch }, { update });

  const warnings = [];
  if (!isGitRepo(dir)) {
    if (!body.initGit) throw new Error('Ce dossier n’est pas un dépôt git.');
    const init = spawnSync('git', ['init', '-b', branch], { cwd: dir, encoding: 'utf8', windowsHide: true });
    if (init.status !== 0) throw new Error(`git init en échec : ${(init.stderr || init.stdout).trim()}`);
    warnings.push(`Dépôt git créé sur la branche ${branch}.`);
  }
  const branches = await listBranches(dir);
  const hasCommits = spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: dir, windowsHide: true }).status === 0;
  if (hasCommits && !branches.local.includes(branch)) {
    throw new Error(`La branche « ${branch} » n’existe pas dans ce dépôt (branches : ${branches.local.join(', ') || 'aucune'}).`);
  }

  const { files } = prepareProjectFiles({ toolRoot: ctx.toolRoot, dir, name, branch, configEdits: body.config });
  const { entry: saved, added, rebalanced } = upsertProjectEntry(
    ctx.projectsFile,
    { ...entry, id, path: dir, name, branch },
    { update, autoColor: Boolean(body.autoColor) },
  );

  let commit = null;
  if (body.commit) {
    if (branches.current && branches.current !== branch) {
      commit = { ok: false, error: `Le projet est sur la branche « ${branches.current} » : bascule sur « ${branch} » puis commite les fichiers scripts/auto-improve et .gitignore.` };
    } else {
      commit = await commitPreparedFiles(dir, update ? 'chore: réglages Auto-Improve Master' : 'chore: prépare Auto-Improve Master');
    }
  }
  return { ok: true, project: saved, added, rebalanced, files, commit, warnings };
}

/**
 * Traite une route /api/setup*. Renvoie true si la requête a été prise en charge.
 * ctx : { toolRoot, projectsFile, envFile, readJsonBody, sendJson, isBusy }
 */
export async function handleSetupRoute(req, res, url, ctx) {
  if (!url.pathname.startsWith('/api/setup')) return false;
  const { sendJson, env = process.env } = ctx;
  const route = `${req.method} ${url.pathname}`;
  const requireAdmin = () => {
    const auth = checkAdminAccess(req, { env });
    if (auth.ok) return true;
    sendJson(res, auth.status, { error: auth.authRequired ? `${auth.error} Saisis-le dans Menu › Paramètres, puis réessaie.` : auth.error, authRequired: Boolean(auth.authRequired) });
    return false;
  };

  try {
    if (route === 'GET /api/setup') {
      const force = url.searchParams.get('force') === '1';
      let projectsError = null;
      const [items, projects] = await Promise.all([
        prerequisites(force),
        projectSummaries(ctx).catch((err) => { projectsError = err.message; return []; }),
      ]);
      sendJson(res, 200, {
        prerequisites: items,
        env: readEnvSummary(ctx.envFile),
        projects,
        projectsError,
        port: ctx.port,
        platform: process.platform,
        home: os.homedir(),
        toolRoot: ctx.toolRoot,
      });
      return true;
    }

    if (route === 'GET /api/setup/browse') {
      if (!requireAdmin()) return true;
      sendJson(res, 200, browseFolder(url.searchParams.get('dir') || '', { drives: url.searchParams.get('drives') === '1' }));
      return true;
    }

    if (req.method !== 'POST') return false;
    if (!requireAdmin()) return true;
    const body = await ctx.readJsonBody(req, res);
    if (!body) return true;

    if (route === 'POST /api/setup/inspect') {
      let existingProjects = [];
      let suggestedColor = null;
      try {
        existingProjects = loadProjects(ctx.projectsFile);
        suggestedColor = pickDistinctColor(existingProjects.map((p) => p.color));
      } catch { /* projects.json peut être absent ou invalide */ }
      const ynhSuffix = String(ctx.getConfig?.('behavior.yunohostRepoSuffix') || '_ynh').trim() || '_ynh';
      const defaultSshHost = String(ctx.getConfig?.('behavior.yunohostDefaultSshHost') || '').trim();
      const info = await inspectProject(ctx.toolRoot, absolute(body.path), body.name, {
        ynhSuffix,
        existingProjects,
        defaultSshHost,
      });
      sendJson(res, 200, { ...info, suggestedColor });
      return true;
    }
    if (route === 'POST /api/setup/test-ssh') {
      sendJson(res, 200, await testSshConnection(body.host));
      return true;
    }
    if (ctx.isBusy()) {
      sendJson(res, 409, { error: 'Un cycle ou une opération est en cours : attends qu’il se termine pour changer la configuration.' });
      return true;
    }
    if (route === 'POST /api/setup/env') {
      // Écrit uniquement dans .env : indépendant des dépôts et de projects.json, autorisé pendant un hook d'onboarding.
      writeEnvValues(ctx.envFile, ctx.envExampleFile, body.values || {});
      prereqCache = null; // Une nouvelle clé change l'état des moteurs.
      const portChanged = body.values?.PORT !== undefined && String(body.values.PORT || '4100') !== String(ctx.port);
      sendJson(res, 200, { ok: true, env: readEnvSummary(ctx.envFile), restartNeeded: portChanged });
      return true;
    }

    if (activeSetupWrites > 0) {
      sendJson(res, 409, { error: 'Un cycle ou une opération est en cours : attends qu’il se termine pour changer la configuration.' });
      return true;
    }

    activeSetupWrites += 1;
    try {
      if (route === 'POST /api/setup/project') {
        sendJson(res, 200, await saveProject(ctx, body));
        return true;
      }
      if (route === 'POST /api/setup/project/remove') {
        removeProjectEntry(ctx.projectsFile, String(body.id || ''));
        sendJson(res, 200, { ok: true });
        return true;
      }
      if (route === 'POST /api/setup/projects/colors') {
        const projects = spreadProjectColorsFile(ctx.projectsFile);
        sendJson(res, 200, { ok: true, projects });
        return true;
      }
      if (route === 'POST /api/setup/project/runner') {
        const p = loadProjects(ctx.projectsFile).find((x) => x.id === body.id);
        if (!p) throw new Error('Projet introuvable.');
        updateRunner(ctx.toolRoot, p.path, p.name);
        const { current } = await listBranches(p.path);
        const commit = body.commit && current === p.branch
          ? await commitPreparedFiles(p.path, 'chore: met à jour le runner Auto-Improve Master')
          : (body.commit ? { ok: false, error: `Le projet est sur « ${current} » et non « ${p.branch} » : commite le fichier toi-même.` } : null);
        sendJson(res, 200, { ok: true, commit });
        return true;
      }
      sendJson(res, 404, { error: 'Route de configuration inconnue.' });
      return true;
    } finally {
      activeSetupWrites -= 1;
    }
  } catch (err) {
    if (!res.headersSent) sendJson(res, 400, { error: err?.message || 'Erreur de configuration.' });
    return true;
  }
}
