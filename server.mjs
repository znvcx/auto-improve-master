#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDeployment, deployGithubWorkflow, deployYnh } from './lib/deploy.mjs';
import { getAgyUsage, getAvailableModels } from './lib/agy-usage.mjs';
import { getClaudeUsage } from './lib/claude-usage.mjs';
import { getCodexUsage } from './lib/codex.mjs';
import { getGrokUsage } from './lib/grok.mjs';
import { mapLimit, runAsync, spawnStreaming } from './lib/exec.mjs';
import { ensureWorkBranch, validateCommitMessage, workBranch } from './lib/git.mjs';
import { mergePr, runPrAudit } from './lib/github.mjs';
import { runPrFix } from './lib/pr-fix.mjs';
import {
  getRun, listModelResults, listRunIds, listRuns, MAX_STEP_LOG_CHARS, recoverRuns, saveRun, truncateLog, writeRecord,
} from './lib/history.mjs';
import { securityHeaders, validateRequestSecurity } from './lib/http-security.mjs';
import { ideaTitle, parseIssueNumberFromUrl, sanitizeIssueLabel, validateIdeaText } from './lib/idea.mjs';
import { allowSleep, keepAwake } from './lib/keep-awake.mjs';
import { buildMap } from './lib/mindmap.mjs';
import { buildStepSummary } from './lib/step-summary.mjs';
import { buildBilan, causesToExplain, explainCauses, loadMemory, readProjects, setSettled } from './lib/bilan.mjs';
import { analyzeStepFailure, createFailureIssue, shouldAnalyzeFailure } from './lib/failure-analysis.mjs';
import { handleNativeLaunch } from './lib/native-launch.mjs';
import { openLocalFolder } from './lib/open-folder.mjs';
import { deletePatch, readPatch } from './lib/patches.mjs';
import {
  expiringQuotas, loadPilot, nextExpiring, PILOT_MODES, PROVIDER_LABELS, quotaView, savePilot, stoppedByQuota, suggestSwitch,
} from './lib/pilot.mjs';
import { getProjectStatus, invalidateProjectStatusCache, loadProjects, removeRunLock } from './lib/projects.mjs';
import { buildProjectEvolution, computePassStatsSummary, parsePassHistoryJsonl } from './lib/pass-stats.mjs';
import { buildQueue, cureStepBudget, cureTokensLeft, cureTreats, nextSteps, parseQuotaMarkerLine, parseStepOutcome, QUOTA_MARKER, redoStep, switchEngine } from './lib/queue.mjs';
import { createAppConfigStore } from './lib/app-config.mjs';
import { createTelemetry } from './lib/telemetry.mjs';
import { listThemes } from './lib/themes.mjs';
import { checkAdminAccess, handleAppConfigRoute } from './lib/app-config-routes.mjs';
import {
  buildModelDescriptions,
  generateAndSaveModelCard,
  loadModelCatalog,
  loadSavedModelCards,
  normalizeModelKey,
} from './lib/model-descriptions.mjs';
import { handleSetupRoute } from './lib/setup-routes.mjs';
import { autoUpdateRunner } from './lib/onboard.mjs';


import { fetchIssueThread, fetchIssueUrl, OPEN_ISSUES_ARGS, parseOpenIssues, postIssueReply } from './lib/issues.mjs';
import { shutdownServer, spawnDetachedServer } from './lib/server-control.mjs';
import { cancelPcShutdown, schedulePcShutdown } from './lib/shutdown.mjs';
import { addSubagent, deleteSubagent, generateSubagentWithAI, invokeReadOnlyAI, moveSubagent, updateSubagent } from './lib/subagents.mjs';
import { addMotif, MOTIF_MARKER, parseMotifLine } from './lib/contagion.mjs';
import { trialConfig } from './lib/epreuve.mjs';
import { computeStepQuotaUsage, formatStepUsageLine, mergeTokenUsage, parseUsageMarkerLine, USAGE_MARKER } from './lib/token-usage.mjs';
import { checkReadable, parseUntil, UntilRun } from './lib/until.mjs';
import { applyToolUpdate, checkToolUpdate } from './lib/updater.mjs';
import { handleVitrineRoute, openVitrineKey } from './lib/vitrine-routes.mjs';
import { planWrapup, runWrapupProject } from './lib/wrapup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Réglages propres au poste (clés d'API, port…) : transmis aussi à git et à gh. Les moteurs n'en reçoivent qu'une partie (engineEnv).
const ENV_FILE = path.join(HERE, '.env');
if (fs.existsSync(ENV_FILE)) {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch (err) {
    console.error(`.env illisible : ${err.message}`);
    process.exit(1);
  }
}
const PUBLIC_DIR = path.join(HERE, 'public');
const PROJECTS_FILE = path.join(HERE, 'projects.json');
const VITRINE_FILE = path.join(HERE, 'vitrine.json');
// Défauts prouvés dans un projet, à rechercher dans les autres (lib/contagion.mjs).
const MOTIFS_FILE = path.join(HERE, '.auto-improve', 'motifs.json');
const BILAN_FILE = path.join(HERE, '.auto-improve', 'bilan.json');
// Consigne de méthode retenue par « npm run evoluer » (scripts/evoluer.mjs).
const CONSIGNE_FILE = path.join(HERE, '.auto-improve', 'consigne.json');
const VITRINE_DATA_DIR = path.join(HERE, '.auto-improve', 'vitrine');
// Les tests écrivent ailleurs : l'historique est limité, ils en chasseraient les vrais cycles.
const RUNS_DIR = process.env.AIM_RUNS_DIR ? path.resolve(process.env.AIM_RUNS_DIR) : path.join(HERE, '.runs');
const PILOT_FILE = process.env.AIM_PILOT_FILE ? path.resolve(process.env.AIM_PILOT_FILE) : path.join(HERE, '.auto-improve', 'pilot.json');
const APP_CONFIG_FILE = process.env.AIM_APP_CONFIG_FILE ? path.resolve(process.env.AIM_APP_CONFIG_FILE) : path.join(HERE, '.auto-improve', 'app-config.json');
const APP_CONFIG_HISTORY_FILE = process.env.AIM_APP_CONFIG_HISTORY_FILE
  ? path.resolve(process.env.AIM_APP_CONFIG_HISTORY_FILE)
  : path.join(HERE, '.auto-improve', 'app-config-history.json');
const MODEL_CATALOG_CACHE_FILE = path.join(HERE, '.auto-improve', 'model-catalog-cache.json');
const MODEL_CARDS_CACHE_FILE = path.join(HERE, '.auto-improve', 'model-cards-cache.json');
const appConfig = createAppConfigStore({
  configFile: APP_CONFIG_FILE,
  historyFile: APP_CONFIG_HISTORY_FILE,
});
// Hors des Paramètres : ni l'import, ni une remise à zéro ne peuvent répondre à la place de l'utilisateur.
const telemetry = createTelemetry({
  app: 'auto-improve-master',
  version: JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version,
  file: path.join(HERE, '.auto-improve', 'participation.json'),
  url: process.env.AIM_PING_URL ?? 'https://ping.zrx.one/',
});
const deployConfig = { getConfig: (key) => appConfig.get(key) };
const pilotIntervalMs = () => Number(appConfig.get('performance.pilotIntervalSec') || 300) * 1000;
const saveIntervalMs = () => Number(appConfig.get('performance.saveIntervalSec') || 15) * 1000;
const maxMemLogChars = () => Number(appConfig.get('performance.maxMemLogChars') || 500_000);
const sseHeartbeatMs = () => Number(appConfig.get('performance.sseHeartbeatSec') || 25) * 1000;
const statusCacheMs = () => Math.max(0, Number(appConfig.get('performance.statusCacheSec') ?? 30)) * 1000;
const PORT = Number(process.env.PORT || 4100);
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);
const effectiveAllowedHosts = () => {
  const extra = appConfig.get('integrations.extraAllowedHosts') || [];
  return [...ALLOWED_HOSTS, ...extra];
};
const MAX_BODY_BYTES = 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const clients = new Set();
const prProcessGroups = new WeakSet();

const state = {
  running: false,
  starting: false,
  maintenance: false,
  stopRequested: false,
  activeChild: null,
  activeChildren: new Map(),
  forceStopCleanups: new Set(),
  queue: [],
  activeStepIndex: -1,
  logsByStep: {},
  tokenUsageByModel: {},
  startedAt: null,
  finishedAt: null,
  shutdownOnFinish: false,
  shutdownPending: false,
  shutdownNotice: null,
  waiting: null, // attente d'un quota : { at, reason }
  stopReason: null, // pourquoi un cycle en boucle s'est terminé
};

function recordStepTokenUsage(step, entries) {
  if (!entries || entries.length === 0) return;
  mergeTokenUsage(state.tokenUsageByModel, entries);
  step.tokenUsage = mergeTokenUsage(step.tokenUsage || {}, entries);
  broadcast('token_usage', {
    tokenUsageByModel: state.tokenUsageByModel,
    stepId: step.id,
    stepTokenUsage: step.tokenUsage,
  });
}

const pilot = await loadPilot(PILOT_FILE, null);
const pilotMode = () => pilot.mode ?? (appConfig.get('behavior.defaultPilotMode') || 'off');
const enabledProviders = () => appConfig.get('behavior.enabledProviders') ?? Object.keys(PROVIDER_LABELS);
const allowedStep = (step) => [step.provider, step.review].every((p) => !p || enabledProviders().includes(p));
if (pilot.keepAwake) keepAwake();
let pilotOffer = null; // suggestion en attente d'une réponse
let saveChain = Promise.resolve();
const runIssueLocks = new Map();
function withRunLock(runId, fn) {
  const prev = runIssueLocks.get(runId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  runIssueLocks.set(runId, next);
  next.finally(() => {
    if (runIssueLocks.get(runId) === next) runIssueLocks.delete(runId);
  }).catch(() => {});
  return next;
}
let saveTimer = null;
let pilotTimer = null;
let sseHeartbeatTimer = null;
let shuttingDown = false;
const SERVER_BOOT_ID = randomUUID();
const activeQuotaMeasurements = new Map();

function schedulePilotTimer() {
  if (pilotTimer) clearInterval(pilotTimer);
  pilotTimer = setInterval(() => pilotTick().catch((err) => console.error('Pilote :', err)), pilotIntervalMs());
}

function scheduleSseHeartbeat() {
  if (sseHeartbeatTimer) clearInterval(sseHeartbeatTimer);
  sseHeartbeatTimer = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clients.delete(res);
      }
    }
  }, sseHeartbeatMs());
}

appConfig.onChange((_snapshot, diff) => {
  const deploymentChanged = diff.some(({ key }) => key === 'features.requireNewDeployCommit' || key.startsWith('content.deploy'));
  broadcast('config_updated', { values: appConfig.getPublic(), deploymentChanged });
  if (diff.some(({ key }) => ['behavior.enabledProviders', 'behavior.defaultPilotMode'].includes(key))) setOffer(null);
  if (diff.some((d) => d.key === 'performance.pilotIntervalSec') && pilotTimer) {
    schedulePilotTimer();
  }
  if (diff.some((d) => d.key === 'performance.sseHeartbeatSec') && sseHeartbeatTimer) {
    scheduleSseHeartbeat();
  }
  if (diff.some((d) => d.key === 'performance.saveIntervalSec') && saveTimer && state.running) {
    clearInterval(saveTimer);
    saveTimer = setInterval(saveIfChanged, saveIntervalMs());
  }
});

let unsaved = false;
const saveIfChanged = () => { if (unsaved) persistRun(); };

// L'historique est écrit au fil du cycle, pour survivre à une coupure.
function persistRun(complete = false) {
  unsaved = false;
  // Le journal d'une étape finie ne garde en mémoire que ce qui est enregistré : un cycle en boucle peut durer des jours.
  for (const step of state.queue) {
    const log = state.logsByStep[step.id];
    if (step.durationMs && !['running', 'pending'].includes(step.status) && log?.length > MAX_STEP_LOG_CHARS) {
      state.logsByStep[step.id] = truncateLog(log, MAX_STEP_LOG_CHARS - 200);
    }
  }
  const snapshot = {
    ...structuredClone({
      id: state.runId,
      complete,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt || new Date().toISOString(),
      queue: state.queue,
      tokenUsageByModel: state.tokenUsageByModel,
    }),
    // Les journaux sont des chaînes, jamais modifiées sur place : les copier ne servirait à rien.
    logsByStep: { ...state.logsByStep },
  };
  saveChain = saveChain.then(() => saveRun(RUNS_DIR, snapshot)).catch((err) => {
    unsaved = true;
    console.error("Échec de sauvegarde de l'historique :", err);
  });
  return saveChain;
}

function beginRun() {
  state.running = true;
  state.stopRequested = false;
  state.startedAt = new Date().toISOString();
  state.finishedAt = null;
  state.runId = `run-${state.startedAt.replace(/[:.]/g, '-').slice(0, 23)}`;
  keepAwake();
  persistRun();
  saveTimer = setInterval(saveIfChanged, saveIntervalMs());
}

const USAGE_FETCHERS = { claude: getClaudeUsage, agy: getAgyUsage, codex: getCodexUsage, grok: getGrokUsage };

async function allUsages(force = false) {
  const [claude, agy, codex, grok] = await Promise.all([getClaudeUsage({ force }), getAgyUsage({ force }), getCodexUsage({ force }), getGrokUsage()]);
  return { claude, agy, codex, grok };
}

async function fetchQuotaUsages(providers, { force = true } = {}) {
  const entries = await Promise.all(
    providers.map(async (p) => {
      const fn = USAGE_FETCHERS[p];
      if (!fn) return [p, null];
      const res = await fn({ force }).catch(() => null);
      return [p, res];
    }),
  );
  return Object.fromEntries(entries);
}

function setOffer(offer) {
  pilotOffer = offer;
  broadcast('pilot', { mode: pilotMode(), offer });
}

function persistPilot() {
  return savePilot(PILOT_FILE, pilot).catch((err) => console.error('Réglage du pilote non enregistré :', err));
}

const switchText = (c) => `${PROVIDER_LABELS[c.from]} est à ${c.left} %. ${PROVIDER_LABELS[c.to]} a ${c.toLeft} %.`;

const SPENT = { available: true, fiveHour: { usedPercent: 100 }, thirdPartyFiveHour: { usedPercent: 100 } };

/** Quotas lus, corrigés par ce que les étapes du cycle ont constaté : un moteur coupé est à 0 % même si son compteur dit autre chose. */
async function cycleUsages(force = false) {
  const usages = await allUsages(force);
  return state.running ? { ...usages, ...Object.fromEntries([...exhaustedEngines.keys()].map((p) => [p, SPENT])) } : usages;
}

/** Moteurs activés auxquels il reste des tokens : un moteur à sec ne doit pas revenir comme relecteur. */
const liveProviders = (usages) => enabledProviders().filter((p) => !(quotaView(usages[p], p)?.headroom <= 0));

/**
 * Avant chaque étape : si le moteur prévu est à 0 %, suggère ou applique un remplacement.
 * Retourne false si l'étape ne doit pas être lancée (plus aucun quota nulle part).
 */
async function pilotStep(step) {
  if (pilotMode() === 'off' || !step.provider) return true;
  const usages = await cycleUsages();
  const change = suggestSwitch(usages, step.provider, step.model, enabledProviders());
  // Lancer sans quota ferait échouer l'étape pour rien.
  if (!change) return !(pilotMode() === 'auto' && quotaView(usages[step.provider], step.provider, step.model)?.headroom <= 0);
  const text = switchText(change);
  if (pilotMode() === 'auto') {
    switchEngine(step, change.to, liveProviders(usages));
    appendLog(step.id, `Pilote : ${text} Étape confiée à ${PROVIDER_LABELS[change.to]} (${step.model}).\n\n`);
  } else if (!pilot.handled.includes(`switch:${state.runId}:${change.from}`)) {
    setOffer({ ...change, kind: 'switch', key: `switch:${state.runId}:${change.from}`, message: `${text} Basculer les étapes restantes ?` });
  }
  return true;
}

/** Après un échec faute de quota : le sous-agent non terminé est refait avec un autre moteur. */
async function pilotRedo(step, index) {
  if (pilotMode() === 'off' || !step.provider || step.status !== 'failed' || state.stopRequested) return;
  const usages = await cycleUsages(true);
  const logText = state.logsByStep[step.id] || '';
  if (!stoppedByQuota(usages[step.provider], step.provider, step.model, logText)) return;
  step.detail = `Coupée par le quota. ${step.detail || ''}`.trim();
  // Le moteur est à bout : on l'écarte même s'il lui reste une miette au compteur.
  const left = { ...usages, [step.provider]: SPENT };
  for (const tried of step.triedEngines || []) left[tried] = null;
  const change = suggestSwitch(left, step.provider, '', enabledProviders());
  if (!change) return;
  const redo = redoStep(step, change.to, logText, liveProviders({ ...usages, [step.provider]: SPENT }));
  if (pilotMode() === 'auto') {
    const at = state.queue.indexOf(step);
    state.queue.splice(at >= 0 ? at + 1 : index + 1, 0, redo);
    broadcast('steps', { queue: state.queue });
  } else {
    setOffer({
      ...change, kind: 'switch', redo, key: `redo:${state.runId}:${step.id}`,
      message: `${PROVIDER_LABELS[change.from]} est épuisé, le sous-agent n'est pas terminé. Le refaire avec ${PROVIDER_LABELS[change.to]} ?`,
    });
  }
}

/** Au repos : signale (ou utilise) un quota qui va être remis à zéro sans avoir servi. */
async function pilotTick() {
  if (pilotMode() === 'off' || !pilot.lastRun || state.running || state.starting || state.maintenance || state.shutdownPending) return;
  const found = nextExpiring(expiringQuotas(await allUsages(true)).filter(({ provider }) => enabledProviders().includes(provider)), pilot.handled, pilot.launched);
  if (!found) {
    if (pilotOffer?.kind === 'launch') setOffer(null);
    return;
  }
  const windowName = found.window === '5h' ? 'sur 5 heures' : 'sur 7 jours';
  const delay = found.minutes >= 120 ? `${Math.round(found.minutes / 60)} h` : `${found.minutes} min`;
  const message = `${PROVIDER_LABELS[found.provider]} : ${found.left} % du quota ${windowName} seront perdus dans ${delay}.`;
  if (pilotMode() === 'auto') {
    pilot.launched[found.key] = found.left;
    await persistPilot();
    const error = launchFromPilot(found.provider);
    setOffer({ kind: 'notice', key: found.key, message: error ? `${message} Lancement impossible : ${error}` : `${message} Cycle lancé automatiquement.` });
  } else {
    setOffer({ kind: 'launch', key: found.key, provider: found.provider, left: found.left, message: `${message} Relancer le dernier cycle ?` });
  }
}

function setWaiting(waiting) {
  state.waiting = waiting;
  broadcast('waiting', { waiting });
}

/** Attend l'heure donnée ; le bouton d'arrêt reste pris en compte. */
async function sleepUntil(at) {
  while (!state.stopRequested && Date.now() < at) {
    await new Promise((resolve) => { setTimeout(resolve, Math.min(2000, at - Date.now())); });
  }
}

/** Cycle en boucle : prépare l'étape `index`, en attendant les quotas si besoin. False = terminé. */
async function prepareUntil(run, index) {
  while (!state.stopRequested) {
    const usages = await allUsages();
    if (state.stopRequested) break;
    const before = state.queue.map((s) => s.id).join();
    const next = run.prepare(state.queue, index, usages);
    if (state.queue.map((s) => s.id).join() !== before) broadcast('steps', { queue: state.queue });
    if (next.action === 'run') return true;
    if (next.action === 'end') {
      state.stopReason = next.reason;
      return false;
    }
    // Ne pas garder un processus terminé : « Forcer l'arrêt » viserait un PID peut-être réattribué.
    state.activeChild = null;
    state.activeStepIndex = -1;
    setWaiting({ at: next.at, reason: next.reason });
    persistRun();
    await sleepUntil(next.at);
    setWaiting(null);
  }
  state.stopReason = "Arrêté par l'utilisateur";
  return false;
}

/** Réglages d'une Cure, lus au lancement. */
function cureSettings(body, projects) {
  const agents = Number(appConfig.get('behavior.essaimAgents')) || 1;
  return {
    corrections: body.cureCorrections ?? appConfig.get('behavior.cureCorrections'),
    agents,
    filet: appConfig.get('behavior.cureFilet'),
    tournoi: appConfig.get('features.tournoi') === false ? [] : enabledProviders(),
    epreuves: appConfig.get('features.epreuve') === false ? [] : projects.filter((p) => trialConfig(p, VITRINE_FILE)).map((p) => p.id),
    reprises: (body.cureReprise ?? appConfig.get('features.cureReprise')) === true ? projects.filter((p) => openFindings(p) > 0).map((p) => p.id) : [],
  };
}

/** Défauts trouvés par la dernière Cure du projet et pas encore corrigés. */
function openFindings(project) {
  try {
    const { constats } = JSON.parse(fs.readFileSync(path.join(project.path, '.auto-improve', 'cure.json'), 'utf8'));
    return Array.isArray(constats) ? constats.filter((c) => c?.etat === 'ouvert' && cureTreats(c, appConfig.get('behavior.cureGraviteMin'))).length : 0;
  } catch {
    return 0;
  }
}

// Le programme affiché avant une Cure dit si l'épreuve du réel aura lieu, et si des défauts connus restent à corriger.
const withTrial = (status, project) => ({ ...status, hasTrial: Boolean(trialConfig(project, VITRINE_FILE)), openFindings: openFindings(project) });

function evolvedInstruction() {
  if (appConfig.get('features.consigneEvoluee') === false) return '';
  try {
    return String(JSON.parse(fs.readFileSync(CONSIGNE_FILE, 'utf8')).texte ?? '');
  } catch {
    return '';
  }
}

function startQueue(queue, run = null) {
  state.queue = queue;
  state.stopReason = null;
  state.logsByStep = {};
  state.tokenUsageByModel = {};
  executeQueue(run).catch((err) => {
    console.error("Erreur lors de l'exécution de la file :", err);
  });
}

function readProjectPassCounts(projectsList) {
  const includeInterrupted = Boolean(appConfig.get('behavior.countInterruptedPasses'));
  const recentDays = Number(appConfig.get('behavior.passStatsRecentDays')) || 7;
  const counts = {};
  for (const project of projectsList) {
    try {
      const raw = fs.readFileSync(path.join(project.path, '.auto-improve', 'state.json'), 'utf8');
      const summary = computePassStatsSummary(JSON.parse(raw), { includeInterrupted, recentDays });
      counts[project.id] = summary.completedPasses;
    } catch {
      counts[project.id] = 0;
    }
  }
  return counts;
}

/** Rejoue le dernier cycle lancé à la main avec le moteur donné. Retourne un message d'erreur ou null. */
function launchFromPilot(provider) {
  if (state.running || state.starting || state.maintenance) return 'une opération est déjà en cours';
  // Sans « engines » : le pilote vise le seul quota qui va expirer.
  const { model, perProject, engines, ...base } = pilot.lastRun;
  const projectsList = getProjects();
  const balancePasses = base.balancePasses !== undefined
    ? Boolean(base.balancePasses)
    : Boolean(appConfig.get('features.defaultBalancePasses') ?? false);
  const passCounts = balancePasses ? readProjectPassCounts(projectsList) : null;
  const queue = buildQueue({
    ...base, perProject, provider, balancePasses, ...(passCounts && { passCounts }), enabledProviders: enabledProviders(),
  }, projectsList);
  if (queue.some((step) => !allowedStep(step))) return 'un moteur du cycle est désactivé dans les paramètres';
  if (queue.length === 0) return 'le dernier cycle ne contient aucune étape';
  startQueue(queue);
  return null;
}

function getProjects() {
  return loadProjects(PROJECTS_FILE);
}

function broadcast(event, data) {
  unsaved = true;
  // Une étape finie (commit, push, déploiement) change l'état du projet : l'interface doit le relire.
  if (event === 'step_end') invalidateProjectStatusCache(data.step.projectPath);
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

function appendLog(stepId, chunk) {
  const text = chunk.toString('utf8');
  const limit = maxMemLogChars();
  const next = (state.logsByStep[stepId] || '') + text;
  // Un dixième de marge : sinon, passé la limite, chaque ligne recopierait tout le journal.
  state.logsByStep[stepId] = next.length > limit * 1.1
    ? `[... tronqué ...]\n${next.slice(-limit)}`
    : next;
  broadcast('log', { stepId, text });
}

async function killChildProcess(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    const killed = await runAsync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    if (killed.status !== 0) {
      try { child.kill('SIGKILL'); } catch { /* déjà terminé */ }
    }
  } else {
    try {
      if (prProcessGroups.has(child)) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* déjà terminé */ }
  }
}

function setActiveChild(child, stepId = null) {
  state.activeChild = child;
  if (!stepId) return;
  if (child) state.activeChildren.set(stepId, child);
  else state.activeChildren.delete(stepId);
}

function emitStepEnd(step) {
  step.summary = buildStepSummary(step, state.logsByStep[step.id] || '');
  broadcast('step_end', { index: state.queue.indexOf(step), step });
}

function markStepCancelled(step) {
  step.status = 'skipped';
  step.outcome = 'annulé';
  step.detail = "Arrêt demandé par l'utilisateur";
  emitStepEnd(step);
}

function markStepPassed(step) {
  step.status = 'skipped';
  step.outcome = 'annulé';
  step.detail = 'Étape passée à la demande de l’utilisateur.';
  emitStepEnd(step);
}

function runnerSupports(projectPath, marker) {
  try {
    return fs.readFileSync(path.join(projectPath, 'scripts', 'auto-improve', 'run.mjs'), 'utf8').includes(marker);
  } catch {
    return false;
  }
}

// Moteurs dont le quota s'est épuisé pendant ce cycle (signalé par run.mjs) : leurs étapes suivantes sont sautées
// au lieu d'échouer une à une en quelques secondes. Vidé au début de chaque cycle.
const exhaustedEngines = new Map();
// Projets dont le script n'a pas pu être mis à jour pendant ce cycle : inutile de relancer leurs hooks à chaque étape.
const runnerUpdateFailed = new Set();

async function runSingleStep(step, projects, skipRemainingIssuesFor, run) {
  const getCfg = typeof appConfig !== 'undefined' ? (k) => appConfig.get(k) : () => undefined;
  const issueKey = `${step.round}:${step.projectId}`;
  if (state.stopRequested) {
    markStepCancelled(step);
    return;
  }

  if (step.kind === 'issues' && skipRemainingIssuesFor.has(issueKey)) {
    step.status = 'skipped';
    step.outcome = 'rien à faire';
    step.detail = 'Plus aucune issue ouverte à traiter';
    emitStepEnd(step);
    return;
  }

  if (!allowedStep(step)) {
    step.status = 'skipped';
    step.outcome = 'annulé';
    step.detail = 'Un moteur de cette étape est désactivé dans les paramètres.';
    emitStepEnd(step);
    return;
  }

  // Plafond d'une Cure : plus aucun appel à l'IA pour ce projet, mais le bilan et l'épreuve ont lieu.
  const tokensLeft = step.kind === 'cure' ? cureTokensLeft(state.queue, step.projectId, (Number(appConfig.get('behavior.cureMaxTokens')) || 0) * 1_000_000) : Infinity;
  if (tokensLeft === 0 && !step.sansIA && !step.dryRun) {
    step.status = 'skipped';
    step.outcome = 'plafond atteint';
    step.detail = 'Plafond de tokens de la Cure atteint (Paramètres › Cure & preuves)';
    emitStepEnd(step);
    return;
  }

  // En boucle, c'est le quota du moteur choisi qui décide : le pilote ne le remplace pas.
  // Le bilan et l'épreuve du réel n'appellent pas l'IA : aucun quota ne les empêche.
  const hasQuota = run || step.sansIA || await pilotStep(step).catch((err) => { console.error('Pilote :', err); return true; });
  if (state.stopRequested) {
    markStepCancelled(step);
    return;
  }
  if (!hasQuota) {
    step.status = 'skipped';
    step.outcome = 'quota épuisé';
    step.detail = 'Plus de tokens sur aucun moteur';
    emitStepEnd(step);
    return;
  }

  const spentEngine = [step.provider, step.review].find((engine) => engine && exhaustedEngines.has(engine));
  // En boucle (« jusqu'à… »), UntilRun suit lui-même les quotas, attend leur retour et refait l'étape : on ne la saute pas.
  if (spentEngine && !run && !step.sansIA && step.kind !== 'deploy') {
    step.status = 'skipped';
    step.outcome = 'quota épuisé';
    step.detail = `${PROVIDER_LABELS[spentEngine] || spentEngine} : ${exhaustedEngines.get(spentEngine) || 'quota épuisé'}`;
    emitStepEnd(step);
    return;
  }

  state.activeStepIndex = state.queue.indexOf(step);
  step.runnerStarted = false;
  step.status = 'running';
  state.logsByStep[step.id] = '';
  const t0 = Date.now();
  broadcast('step_start', { index: state.queue.indexOf(step), step });
  persistRun();

  const project = projects.find((p) => p.id === step.projectId);
  if (!project) {
    appendLog(step.id, `Erreur : projet "${step.projectId}" introuvable dans projects.json.\n`);
    step.durationMs = Date.now() - t0;
    step.status = 'failed';
    step.outcome = 'échec';
    step.detail = 'Projet introuvable';
    emitStepEnd(step);
    return;
  }

  const onStepChild = (child) => {
    if (child?.pid) step.runnerStarted = true;
    setActiveChild(child, step.id);
  };
  const usesQuota = !step.sansIA && !step.dryRun && Boolean(step.provider);
  const trackQuotaUsage = usesQuota && typeof allUsages === 'function' && getCfg('features.showStepQuotaUsage') !== false;
  // Enregistrer tout moteur actif même si le suivi est désactivé au lancement, au cas où il serait activé en cours de route.
  const activeQuotaProviders = usesQuota && typeof activeQuotaMeasurements !== 'undefined'
    ? [step.provider, ...(step.review && step.review !== step.provider ? [step.review] : [])]
    : [];
  const trackedQuotaProviders = trackQuotaUsage ? activeQuotaProviders : [];
  const overlappedQuotaProviders = new Set();
  const quotaMeasurement = { overlapped: overlappedQuotaProviders };
  for (const p of activeQuotaProviders) {
    let active = activeQuotaMeasurements.get(p);
    if (!active) {
      active = new Set();
      activeQuotaMeasurements.set(p, active);
    }
    if (active.size > 0) {
      overlappedQuotaProviders.add(p);
      for (const other of active) other.overlapped.add(p);
    }
    active.add(quotaMeasurement);
  }
  const releaseQuotaMeasurement = () => {
    for (const p of activeQuotaProviders) {
      const active = activeQuotaMeasurements.get(p);
      if (active) {
        active.delete(quotaMeasurement);
        if (active.size === 0) activeQuotaMeasurements.delete(p);
      }
    }
  };
  try {
    // Lecture fraîche des seuls moteurs mesurés pour ne pas imputer une consommation antérieure.
    const beforeUsages = trackQuotaUsage ? await fetchQuotaUsages(trackedQuotaProviders, { force: true }) : null;
    if (state.stopRequested) {
      markStepCancelled(step);
      return;
    }
    let issueLookup;
    const resolveStepIssueUrl = () => {
      if (!step.issueNumber || step.issueUrl || issueLookup) return;
      issueLookup = fetchIssueUrl(project.path, step.issueNumber).then((url) => {
        if (!url) return;
        step.issueUrl = url;
        broadcast('step_issue', { stepId: step.id, issueNumber: step.issueNumber, issueUrl: url });
        persistRun();
      });
    };

    if (step.kind === 'prs') {
      const onPrChild = (child) => {
        if (child) prProcessGroups.add(child);
        onStepChild(child);
        step.canSkip = Boolean(child?.pid);
        if (step.canSkip) {
          step.skipToken = randomUUID();
          broadcast('steps', { queue: state.queue });
        }
      };
      const res = await (step.prFix ? runPrFix(project, step.id, step.prFix, {
        appendLog,
        setActiveChild: onPrChild,
        provider: step.provider,
        model: step.model,
        dryRun: step.dryRun,
        onUsage: (entries) => recordStepTokenUsage(step, entries),
      }) : runPrAudit(project, step.id, step.dryRun, {
        appendLog,
        setActiveChild: onPrChild,
        provider: step.provider,
        model: step.model,
        onUsage: (entries) => recordStepTokenUsage(step, entries),
        trustedOnly: appConfig.get('features.issuesDeConfiance') !== false,
      }));
      step.durationMs = Date.now() - t0;
      if (step.skipRequested) {
        markStepPassed(step);
        return;
      }
      step.status = res.outcome === 'échec' ? 'failed' : 'done';
      step.outcome = res.outcome;
      step.detail = res.detail;
    } else {
      const branchCheck = await ensureWorkBranch(project.path, { autoCheckout: true, branch: workBranch(project) });
      if (state.stopRequested) {
        markStepCancelled(step);
        return;
      }
      if (!branchCheck.ok) {
        appendLog(step.id, `Erreur : ${branchCheck.error}\n`);
        step.durationMs = Date.now() - t0;
        step.status = 'failed';
        step.outcome = 'échec';
        step.detail = branchCheck.error;
        emitStepEnd(step);
        return;
      }
      if (branchCheck.switched) {
        appendLog(step.id, `Bascule automatique de "${branchCheck.previousBranch}" vers "${branchCheck.branch}".\n\n`);
      }

      if (!step.dryRun && typeof autoUpdateRunner === 'function' && appConfig.get('behavior.runnerAutoUpdate') !== false && !runnerUpdateFailed.has(project.id)) {
        try {
          if (await autoUpdateRunner(HERE, step.projectPath, project.name)) appendLog(step.id, 'Script d’amélioration du projet mis à jour (commit séparé).\n\n');
        } catch (err) {
          runnerUpdateFailed.add(project.id);
          appendLog(step.id, `[avertissement] Script d’amélioration non mis à jour : ${err.message}\n\n`);
        }
        if (state.stopRequested) {
          markStepCancelled(step);
          return;
        }
      }

      // Un ancien run.mjs ignore « --provider codex » et lancerait Claude avec un modèle GPT.
      const outdated = (step.provider === 'codex' && !runnerSupports(step.projectPath, 'handleCodexEvent'))
        || ([step.provider, step.review].includes('grok') && !runnerSupports(step.projectPath, 'handleGrokEvent'))
        || ((step.review || step.kind === 'retry') && !runnerSupports(step.projectPath, 'AIM_RUNNER_V2'))
        || (step.kind === 'cure' && !runnerSupports(step.projectPath, 'cureAudit'))
        || (step.directIssueFix && !runnerSupports(step.projectPath, 'AIM_DIRECT_ISSUE_PROMPT'))
        || (workBranch(project) !== 'main' && !runnerSupports(step.projectPath, 'AIM_BRANCH'));
      if (outdated) {
        const detail = 'run.mjs du projet trop ancien : Configuration › projet › « Mettre à jour le runner », puis commite';
        appendLog(step.id, `Erreur : ${detail}.\n`);
        step.durationMs = Date.now() - t0;
        step.status = 'failed';
        step.outcome = 'échec';
        step.detail = detail;
        emitStepEnd(step);
        return;
      }

      const recordStepIssue = (line) => {
        if (step.issueNumber) return;
        const number = Number(line.match(/^=== .*: issue #(\d+) ===/)?.[1]);
        if (!Number.isSafeInteger(number) || number <= 0) return;
        step.issueNumber = number;
        resolveStepIssueUrl();
      };

      resolveStepIssueUrl();
      let lineBuf = '';
      const handleChunk = (c) => {
        lineBuf += c.toString('utf8');
        let nl;
        let shown = '';
        while ((nl = lineBuf.indexOf('\n')) !== -1) {
          const line = lineBuf.slice(0, nl);
          lineBuf = lineBuf.slice(nl + 1);
          if (line.includes(USAGE_MARKER)) {
            const entries = parseUsageMarkerLine(line);
            if (entries) recordStepTokenUsage(step, entries);
          } else if (line.includes(QUOTA_MARKER)) {
            const spent = parseQuotaMarkerLine(line);
            if (spent) exhaustedEngines.set(spent.provider, spent.message);
          } else if (line.includes(MOTIF_MARKER)) {
            const motif = parseMotifLine(line);
            if (motif && appConfig.get('features.contagion') !== false) {
              try { addMotif(MOTIFS_FILE, project.id, motif); } catch (err) { console.error('Motif non enregistré :', err); }
            }
          } else {
            recordStepIssue(line);
            shown += `${line}\n`;
          }
        }
        if (shown) appendLog(step.id, shown);
      };

      const canSkip = runnerSupports(step.projectPath, 'passer-etape');
      const code = await spawnStreaming('node', step.args, step.projectPath, {
        ipc: canSkip,
        env: {
          AIM_BRANCH: workBranch(project),
          AIM_DIRECT_ISSUE_PROMPT: step.directIssueFix ? getCfg('behavior.directIssuePrompt') : '',
          AIM_KEEP_WORKTREE_ON_RETRY: getCfg('behavior.keepWorktreeOnRetry') === false ? '0' : '1',
          AIM_MAX_RETRIES: String(getCfg('behavior.maxRetryAttempts') ?? 2),
          AIM_MAX_CHANGED_LINES: String(getCfg('behavior.maxChangedLines') ?? 1200),
          AIM_MAX_FILES: String(getCfg('behavior.maxChangedFiles') ?? 40),
          AIM_STRICT_REVIEW: getCfg('behavior.strictReview') ? '1' : '0',
          AIM_PROFILE: getCfg('behavior.projectProfiling') === false ? '0' : '1',
          AIM_PREUVE: String(getCfg('behavior.preuve') ?? 'souple'),
          AIM_BASELINE: getCfg('features.controleAvantPasse') === false ? '0' : '1',
          AIM_LECONS: getCfg('features.lecons') === false ? '0' : '1',
          AIM_REPOS: getCfg('features.reposSousAgents') === false ? '0' : '1',
          AIM_MUTATION_SEC: String(getCfg('behavior.mutationBudgetSec') ?? 480),
          AIM_CARTE: getCfg('features.carteTests') === false ? '0' : '1',
          AIM_EXAMEN: String(getCfg('behavior.examenBugs') ?? 12),
          AIM_TEST_BLOQUE_SEC: String(getCfg('behavior.testBloqueSec') ?? 120),
          AIM_RESERVES: getCfg('features.reserves') === false ? '0' : '1',
          AIM_MUTATION_MAX: String(getCfg('behavior.mutationMax') ?? 60),
          AIM_CONSIGNE: typeof evolvedInstruction === 'function' ? evolvedInstruction() : '',
          AIM_PROJET: step.projectId,
          AIM_MOTIFS: getCfg('features.contagion') === false || typeof MOTIFS_FILE === 'undefined' ? '' : MOTIFS_FILE,
          AIM_ISOLATION: getCfg('features.isolationGemini') === false ? '0' : '1',
          AIM_ATTENTE_MIN: String(getCfg('behavior.attenteTachesMin') ?? 5),
          AIM_CURE_GRAVITE: String(getCfg('behavior.cureGraviteMin') ?? 'moyenne'),
          AIM_CURE_ISSUES: getCfg('features.cureIssues') === false ? '0' : '1',
          AIM_SECURITE_DISCRETE: getCfg('features.securiteDiscrete') === false ? '0' : '1',
          AIM_TESTS_INSTABLES: getCfg('features.testsInstables') === false ? '0' : '1',
          AIM_RETOUCHE: getCfg('features.retoucheReserves') === false ? '0' : '1',
          AIM_REPRISE: getCfg('features.repriseApresQuota') === false ? '0' : '1',
          AIM_ESSAI_APRES_RELECTURE: getCfg('features.essaiApresRelecture') === false ? '0' : '1',
          AIM_RELECTURE_PENDANT_TESTS: String(getCfg('behavior.relecturePendantTestsSec') ?? 20),
          AIM_GARDIEN: String(getCfg('behavior.gardien') ?? 'cure'),
          ...(step.kind === 'cure' && Number.isFinite(tokensLeft) && { AIM_TOKENS_MAX: String(cureStepBudget(state.queue, step, tokensLeft)) }),
          AIM_ISSUES_CONFIANCE: getCfg('features.issuesDeConfiance') === false ? '0' : '1',
          AIM_NAVIGATEUR: String(getCfg('vitrine.browserPath') ?? ''),
        },
        onData: handleChunk,
        onChild: (child) => {
          onStepChild(child);
          step.canSkip = Boolean(canSkip && child?.connected);
          if (step.canSkip) {
            step.skipToken = randomUUID();
            child.on('message', (message) => {
              if (message !== 'commit-termine') return;
              step.canSkip = false;
              broadcast('steps', { queue: state.queue });
            });
            broadcast('steps', { queue: state.queue });
          }
        },
      });
      if (lineBuf) {
        if (lineBuf.includes(USAGE_MARKER)) {
          const entries = parseUsageMarkerLine(lineBuf);
          if (entries) recordStepTokenUsage(step, entries);
        } else if (lineBuf.includes(QUOTA_MARKER)) {
          const spent = parseQuotaMarkerLine(lineBuf);
          if (spent) exhaustedEngines.set(spent.provider, spent.message);
        } else {
          recordStepIssue(lineBuf);
          appendLog(step.id, lineBuf);
        }
      }
      step.durationMs = Date.now() - t0;
      const logText = state.logsByStep[step.id] || '';
      if (step.skipRequested && logText.includes('=== Résultat : étape passée ===')) {
        markStepPassed(step);
        return;
      }
      const parsed = parseStepOutcome(logText, code, step.dryRun);
      step.outcome = parsed.outcome;
      step.detail = parsed.detail;
      step.status = parsed.outcome === 'échec' || code !== 0 ? 'failed' : 'done';

      if (step.kind === 'issues' && /Aucune issue auto-improve à corriger/i.test(logText)) {
        skipRemainingIssuesFor.add(issueKey);
      }
    }

    // Conserver l’URL même si le runner se termine avant la réponse de gh.
    await issueLookup;
    if (step.forceStopped) await waitForForceStopCleanup();
    if (typeof invalidateProjectStatusCache === 'function') invalidateProjectStatusCache(project.path);
    const idx = state.queue.indexOf(step);
    const stepLogText = state.logsByStep[step.id] || '';
    const afterUsages = run
      ? await allUsages(true).catch(() => null)
      : (trackQuotaUsage ? await fetchQuotaUsages(trackedQuotaProviders, { force: true }) : null);
    if (run) run.afterStep(step, afterUsages || {}, stepLogText);
    else await pilotRedo(step, idx).catch((err) => console.error('Pilote :', err));
    if (trackQuotaUsage && beforeUsages && afterUsages) {
      const quotaUsage = computeStepQuotaUsage(beforeUsages, afterUsages, {
        provider: step.provider,
        model: step.model,
        review: step.review,
        reviewModel: step.reviewModel,
        omitProviders: overlappedQuotaProviders,
      });
      if (quotaUsage) step.quotaUsage = quotaUsage;
    }
    if (trackQuotaUsage) {
      const usageLine = formatStepUsageLine(step.tokenUsage, step.quotaUsage);
      if (usageLine) appendLog(step.id, `Consommation : ${usageLine}\n`);
    }
    if (typeof shouldAnalyzeFailure === 'function' && shouldAnalyzeFailure(step) && getCfg('features.failureAnalysis') !== false) {
      const configuredProvider = String(getCfg('behavior.failureAnalysisProvider') || '').trim();
      const configuredModel = String(getCfg('behavior.failureAnalysisModel') || '').trim();
      const timeoutSec = Number(getCfg('behavior.failureAnalysisTimeoutSec')) || 90;
      const analysis = await analyzeStepFailure({
        step,
        logText: stepLogText,
        projectPath: project.path,
        provider: configuredProvider || step.provider,
        model: configuredModel || undefined,
        timeoutMs: timeoutSec * 1000,
      });
      step.failureAnalysis = analysis;
      if (analysis.classification === 'structural' && getCfg('behavior.failureAnalysisAutoIssue') === true) {
        const label = getCfg('behavior.failureAnalysisIssueLabel') || 'source:auto-improve';
        const created = await createFailureIssue({ projectPath: project.path, step, analysis, label });
        if (!created.error && created.url) {
          step.failureAnalysis.issueUrl = created.url;
          step.failureAnalysis.issueNumber = created.number;
          if (typeof invalidateProjectStatusCache === 'function') invalidateProjectStatusCache(project.path);
        } else if (created.error) {
          step.failureAnalysis.issueError = created.error;
        }
      }
    }
    emitStepEnd(step);
  } finally {
    releaseQuotaMeasurement();
    state.activeChildren.delete(step.id);
  }
}

async function executeQueue(run) {
  beginRun();
  exhaustedEngines.clear();
  runnerUpdateFailed.clear();
  const skipRemainingIssuesFor = new Set();

  try {
    const projects = getProjects();

    broadcast('queue', { queue: state.queue, running: true });

    if (run) {
      for (let i = 0; ; i++) {
        if (!state.stopRequested && !await prepareUntil(run, i)) break;
        if (i >= state.queue.length) break;
        await runSingleStep(state.queue[i], projects, skipRemainingIssuesFor, run);
      }
    } else {
      // Parallélisme : quelques tâches par moteur (réglable), jamais deux sur le même projet.
      const inFlight = new Set();
      // Une étape lancée reste « en attente » le temps de lire les quotas : elle occupe déjà sa place.
      const launched = new Set();

      while (true) {
        if (state.stopRequested) {
          for (const step of state.queue) {
            if (step.status === 'pending') markStepCancelled(step);
          }
          if (inFlight.size === 0) break;
        } else {
          const limit = Math.max(1, Math.min(4, Number(appConfig.get('behavior.engineConcurrency')) || 1));
          for (const step of nextSteps(state.queue.map((s) => (launched.has(s) && s.status === 'pending' ? { ...s, status: 'running' } : s)), limit)) {
            launched.add(step);
            const p = runSingleStep(step, projects, skipRemainingIssuesFor, null).finally(() => {
              launched.delete(step);
              inFlight.delete(p);
            });
            inFlight.add(p);
          }
          if (inFlight.size === 0) break;
        }
        await Promise.race(inFlight);
      }
    }
  } finally {
    state.activeChildren.clear();
    state.activeStepIndex = -1;
    await finishRun();
  }
}

async function executeDeployBatch(items) {
  state.queue = items.map(({ project, version, deployment }, i) => {
    const tag = version ? `v${version}` : deployment?.record?.published?.tag;
    return {
      id: `step-deploy-${i + 1}`,
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      kind: 'deploy',
      label: project.deployType === 'yunohost' ? `YunoHost ${tag || ''}`.trim() : `Déploiement prod (${project.workflow})`,
      status: 'pending',
      outcome: null,
      detail: '',
      durationMs: 0,
    };
  });
  state.stopReason = null;
  state.logsByStep = Object.fromEntries(state.queue.map((s) => [s.id, '']));
  state.tokenUsageByModel = {};
  beginRun();
  broadcast('queue', { queue: state.queue, running: true });

  const stopOnFailure = () => Boolean(appConfig.get('features.stopBatchDeployOnFailure'));
  let abortedReason = null;

  try {
    for (let i = 0; i < items.length; i++) {
      const step = state.queue[i];
      const { project, version, deployment: initialDeployment } = items[i];
      if (state.stopRequested || abortedReason) {
        step.status = 'skipped';
        step.outcome = 'annulé';
        step.detail = abortedReason || 'Arrêt demandé';
        emitStepEnd(step);
        continue;
      }

      step.status = 'running';
      state.activeStepIndex = i;
      broadcast('step_start', { index: i, step });

      const t0 = Date.now();
      let res;
      try {
        // Pour un lot de plusieurs projets, on revalide chaque projet juste avant son tour.
        const currentDeployment = items.length === 1 ? initialDeployment : await checkDeployment(project, deployConfig);
        if (!currentDeployment.state.eligible) {
          res = { outcome: 'sauté', detail: currentDeployment.state.message };
        } else {
          const ctx = { ...deployConfig, deployment: currentDeployment, appendLog, setActiveChild };
          if (project.deployType === 'yunohost') {
            res = await deployYnh(project, version, step.id, ctx);
          } else {
            res = await deployGithubWorkflow(project, step.id, ctx);
          }
        }
      } catch (err) {
        appendLog(step.id, `\nErreur : ${err instanceof Error ? err.message : String(err)}\n`);
        res = { outcome: 'échec', detail: err instanceof Error ? err.message : String(err) };
      }

      step.durationMs = Date.now() - t0;
      step.outcome = res.outcome;
      step.detail = res.detail;
      step.status = res.outcome === 'échec' ? 'failed' : 'done';
      emitStepEnd(step);

      if (res.outcome === 'échec' && stopOnFailure() && i < items.length - 1) {
        abortedReason = `Interrompu après l’échec de ${project.name}`;
      }
    }
  } finally {
    state.activeStepIndex = -1;
    await finishRun();
  }
}

async function executeDeploy(project, version, deployment) {
  return executeDeployBatch([{ project, version, deployment }]);
}

/** Fin de journée : un projet après l'autre ; un échec n'arrête que son projet. */
async function executeWrapup(items) {
  state.queue = items.map(({ project }, i) => ({
    id: `step-wrapup-${i + 1}`,
    projectId: project.id,
    projectName: project.name,
    projectPath: project.path,
    kind: 'wrapup',
    label: 'Fin de journée',
    status: 'pending',
    outcome: null,
    detail: '',
    durationMs: 0,
  }));
  state.stopReason = null;
  state.logsByStep = Object.fromEntries(state.queue.map((s) => [s.id, '']));
  state.tokenUsageByModel = {};
  beginRun();
  broadcast('queue', { queue: state.queue, running: true });
  try {
    for (let i = 0; i < items.length; i++) {
      const step = state.queue[i];
      if (state.stopRequested) {
        markStepCancelled(step);
        continue;
      }
      state.activeStepIndex = i;
      step.status = 'running';
      broadcast('step_start', { index: i, step });
      const t0 = Date.now();
      let res;
      try {
        res = await runWrapupProject(HERE, items[i].project, items[i].choice, step.id, {
          ...deployConfig,
          appendLog,
          setActiveChild,
          shouldStop: () => state.stopRequested,
        });
      } catch (err) {
        appendLog(step.id, `\nErreur : ${err instanceof Error ? err.message : String(err)}\n`);
        res = { outcome: 'échec', detail: err instanceof Error ? err.message : String(err) };
      }
      step.durationMs = Date.now() - t0;
      step.outcome = res.outcome;
      step.detail = res.detail;
      step.status = res.outcome === 'échec' ? 'failed' : res.outcome === 'annulé' ? 'skipped' : 'done';
      emitStepEnd(step);
    }
  } finally {
    state.activeStepIndex = -1;
    await finishRun();
  }
}

/** Vitrine : captures ou mise en ligne, une étape après l'autre, dans le même suivi que les cycles. */
async function executeVitrine(jobs) {
  state.queue = jobs.map(({ projectId, projectName, label }, i) => ({
    id: `step-vitrine-${i + 1}`,
    projectId,
    projectName,
    kind: 'vitrine',
    label,
    status: 'pending',
    outcome: null,
    detail: '',
    durationMs: 0,
  }));
  state.stopReason = null;
  state.logsByStep = Object.fromEntries(state.queue.map((s) => [s.id, '']));
  state.tokenUsageByModel = {};
  beginRun();
  broadcast('queue', { queue: state.queue, running: true });
  try {
    for (let i = 0; i < jobs.length; i++) {
      const step = state.queue[i];
      if (state.stopRequested) {
        markStepCancelled(step);
        continue;
      }
      state.activeStepIndex = i;
      step.status = 'running';
      broadcast('step_start', { index: i, step });
      const t0 = Date.now();
      let res;
      try {
        res = await jobs[i].run(step.id, { appendLog, setActiveChild, shouldStop: () => state.stopRequested });
      } catch (err) {
        appendLog(step.id, `\nErreur : ${err instanceof Error ? err.message : String(err)}\n`);
        res = { outcome: 'échec', detail: err instanceof Error ? err.message : String(err) };
      }
      step.durationMs = Date.now() - t0;
      step.outcome = res.outcome;
      step.detail = res.detail;
      step.status = res.outcome === 'échec' ? 'failed' : res.outcome === 'annulé' ? 'skipped' : 'done';
      emitStepEnd(step);
    }
  } finally {
    state.activeStepIndex = -1;
    await finishRun();
  }
}

// Bilan d'AIM : le diagnostic en cours, partagé entre la fin d'un cycle et le bouton de l'écran.
let diagnosticRunning = null;
const bilanOptions = () => ({ jours: Number(appConfig.get('behavior.bilanJours')) || 30, seuil: Number(appConfig.get('behavior.bilanSeuil')) || 3 });

/** Explique les causes d'échec qui reviennent, avec le moteur d'analyse choisi ou celui du dernier cycle. Rend le nombre de causes expliquées. */
function runDiagnostic() {
  diagnosticRunning ??= (async () => {
    const last = state.queue.findLast((s) => s.provider && !exhaustedEngines.has(s.provider));
    const provider = String(appConfig.get('behavior.failureAnalysisProvider') || '') || last?.provider || enabledProviders()[0];
    const model = String(appConfig.get('behavior.failureAnalysisModel') || '').trim() || (last?.provider === provider ? last.model : undefined);
    const timeoutMs = (Number(appConfig.get('behavior.bilanDelaiSec')) || 300) * 1000;
    return explainCauses({
      projects: getProjects(), file: BILAN_FILE, toolRoot: HERE, provider, model, ...bilanOptions(),
      aiRunner: (request) => invokeReadOnlyAI({ ...request, timeoutMs }),
    });
  })().finally(() => { diagnosticRunning = null; });
  return diagnosticRunning;
}

async function waitForForceStopCleanup() {
  while (state.forceStopCleanups.size > 0) {
    await Promise.allSettled([...state.forceStopCleanups]);
  }
}

async function finishRun() {
  await waitForForceStopCleanup();
  const worked = state.queue.some((s) => s.provider && !s.dryRun && ['done', 'failed'].includes(s.status));
  clearInterval(saveTimer);
  invalidateProjectStatusCache();
  state.finishedAt = new Date().toISOString();
  await persistRun(true);
  state.running = false;
  state.waiting = null;
  if (!pilot.keepAwake) allowSleep();
  if (pilotOffer?.kind === 'switch' && !pilotOffer.redo) setOffer(null);

  broadcast('run_end', { queue: state.queue, finishedAt: state.finishedAt, stopReason: state.stopReason });

  if (worked && !state.stopRequested && appConfig.get('features.bilanAim') !== false && appConfig.get('features.bilanDiagnostic') !== false) {
    const done = runDiagnostic().catch((err) => console.error('Diagnostic du bilan :', err.message));
    // Le PC ne s'éteint qu'une fois le diagnostic rendu. Un cycle relancé entre-temps garde l'extinction pour sa propre fin.
    if (state.shutdownOnFinish) await done;
    if (state.running) return;
  }

  if (state.shutdownOnFinish) {
    const wasStopped = state.stopRequested;
    state.shutdownOnFinish = false;
    broadcast('shutdown_changed', { enabled: false });

    if (wasStopped) {
      state.shutdownPending = false;
      state.shutdownNotice = "Extinction automatique annulée suite à l'arrêt du cycle.";
      broadcast('shutdown_status', {
        triggered: false,
        cancelledByStop: true,
        message: state.shutdownNotice,
      });
    } else {
      const res = schedulePcShutdown();
      state.shutdownPending = res.ok;
      state.shutdownNotice = res.ok
        ? 'Extinction du PC programmée dans 15 secondes.'
        : `Échec de l'extinction automatique : ${res.error}`;
      broadcast('shutdown_status', {
        triggered: res.ok,
        error: res.error,
        delaySeconds: 15,
        message: state.shutdownNotice,
      });
    }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    req.on('data', (c) => {
      if (settled) return;
      bytes += c.length;
      if (bytes > MAX_BODY_BYTES) {
        settled = true;
        req.pause();
        const err = new Error('Corps de requête trop volumineux.');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = raw ? JSON.parse(raw) : {};
        // Un corps `null`, `0`, `false`, un tableau ou une chaîne ferait planter les routes (ex. /api/stop : body.force)
        // ou laisserait la requête sans réponse (`if (!body) return;`).
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Corps JSON non objet.');
        }
        resolve(parsed);
      } catch {
        reject(new Error('JSON invalide.'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readJsonBody(req, res) {
  try {
    return await readBody(req);
  } catch (err) {
    const status = err?.status || 400;
    if (status === 413) {
      res.writeHead(413, {
        ...securityHeaders(),
        'Content-Type': 'application/json; charset=utf-8',
        Connection: 'close',
      });
      res.end(JSON.stringify({ error: err.message || 'Corps de requête trop volumineux.' }));
    } else {
      sendJson(res, status, { error: err.message || 'Requête invalide.' });
    }
    return null;
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { ...securityHeaders(), 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/** Le message du commit dit ce qui a été fait ; un commit disparu (rebase) laisse la passe telle quelle. */
async function addCommitSummaries(projectPath, attempts) {
  const shas = [...new Set(attempts.map((a) => a.commit))];
  if (!shas.length) return;
  const r = await runAsync('git', ['log', '--no-walk', '--ignore-missing', '--format=%H%n%B%x00', ...shas], projectPath);
  if (r.status !== 0) return;
  const commits = r.stdout.split('\0').map((block) => block.trim().split('\n')).filter(([sha]) => sha);
  for (const attempt of attempts) {
    const found = commits.find(([sha]) => sha.startsWith(attempt.commit));
    if (!found) continue;
    const [, subject = '', ...rest] = found;
    attempt.summary = subject.trim();
    attempt.body = rest.filter((l) => !/^(Co-Authored-By|Tâche automatique|Sous-agent automatique) ?:/i.test(l)).join('\n').trim();
  }
}

// AIM_ADMIN_TOKEN protège, comme les paramètres, tout ce qui agit (lancer, commiter, pousser, modifier) et la vitrine, même en lecture.
const needsAdmin = (method, pathname) => (pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(method)) || /^\/(api\/)?vitrine(\/|$)/.test(pathname);

async function handleRequest(req, res) {
  const securityError = validateRequestSecurity(req, PORT, effectiveAllowedHosts());
  if (securityError) {
    return sendJson(res, securityError.status, { error: securityError.error });
  }
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (needsAdmin(req.method, url.pathname)) {
    // Un lien ou une image ne peut pas envoyer le jeton : leur adresse porte une clé qui n'ouvre que la lecture de la vitrine.
    const keyed = openVitrineKey(url) && req.method === 'GET';
    const access = checkAdminAccess(req);
    if (!access.ok && !(keyed && access.status === 401)) return sendJson(res, access.status, { error: `${access.error} Saisis le jeton dans Menu › Paramètres.`, authRequired: access.authRequired });
  }

  if (await handleAppConfigRoute(req, res, url, {
    configStore: appConfig,
    readJsonBody,
    sendJson,
  })) return;

  if (req.method === 'POST' && url.pathname === '/api/native-launch') {
    return handleNativeLaunch(req, res, {
      port: PORT, readJsonBody, sendJson,
      activePaths: () => !state.running ? [] : state.queue
        .filter((step) => step.status === 'running' && step.projectPath)
        .map((step) => step.projectPath),
    });
  }

  if (await handleSetupRoute(req, res, url, {
    toolRoot: HERE,
    projectsFile: PROJECTS_FILE,
    envFile: ENV_FILE,
    envExampleFile: path.join(HERE, '.env.example'),
    port: PORT,
    getConfig: (key) => appConfig.get(key),
    readJsonBody,
    sendJson,
    isBusy: () => state.running || state.starting || state.maintenance,
  })) return;

  if (await handleVitrineRoute(req, res, url, {
    toolRoot: HERE,
    file: VITRINE_FILE,
    dataDir: VITRINE_DATA_DIR,
    getConfig: (key) => appConfig.get(key),
    getProjects,
    readJsonBody,
    sendJson,
    isBusy: () => state.running || state.starting || state.maintenance || state.shutdownPending,
    launch: (jobs) => {
      executeVitrine(jobs).catch((err) => console.error('Erreur pendant la vitrine :', err));
    },
  })) return;

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: init\ndata: ${JSON.stringify({
      running: state.running,
      queue: state.queue,
      activeStepIndex: state.activeStepIndex,
      logsByStep: state.logsByStep,
      tokenUsageByModel: state.tokenUsageByModel,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      shutdownOnFinish: state.shutdownOnFinish,
      shutdownPending: state.shutdownPending,
      shutdownNotice: state.shutdownNotice,
      waiting: state.waiting,
      stopReason: state.stopReason,
      appConfig: appConfig.getPublic(),
    })}\n\n`);
    clients.add(res);
    res.on('close', () => clients.delete(res));
    res.on('error', () => clients.delete(res));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, bootId: SERVER_BOOT_ID, port: PORT });
  }

  if (req.method === 'GET' && url.pathname === '/api/participation') {
    return sendJson(res, 200, telemetry.status());
  }

  if (req.method === 'POST' && url.pathname === '/api/participation') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'Réponds par oui ou par non.' });
    return sendJson(res, 200, telemetry.set(body.enabled));
  }

  if (req.method === 'GET' && url.pathname === '/api/themes') {
    return sendJson(res, 200, { themes: listThemes() });
  }

  if (req.method === 'GET' && url.pathname === '/api/status') {
    const fast = url.searchParams.get('fast') === '1';
    const force = url.searchParams.get('force') === '1';
    const projectId = url.searchParams.get('projectId');
    const cacheTtlMs = statusCacheMs();
    let vitrineUrls = null;
    try {
      const rawVitrine = JSON.parse(fs.readFileSync(VITRINE_FILE, 'utf8'));
      if (Array.isArray(rawVitrine?.items)) {
        vitrineUrls = new Map();
        for (const it of rawVitrine.items) {
          if (it?.projectId && it?.url) vitrineUrls.set(it.projectId, it.url);
        }
      }
    } catch {
      vitrineUrls = null;
    }
    const passStatsOptions = {
      includeInterruptedPasses: Boolean(appConfig.get('behavior.countInterruptedPasses')),
      passStatsRecentDays: Number(appConfig.get('behavior.passStatsRecentDays')) || 7,
      vitrineUrls,
    };
    const projectsList = getProjects();
    if (projectId) {
      const target = projectsList.find((p) => p.id === projectId);
      if (!target) return sendJson(res, 404, { error: 'Projet introuvable.' });
      const project = withTrial(await getProjectStatus(target, deployConfig, { fast, force, cacheTtlMs, ...passStatsOptions }), target);
      return sendJson(res, 200, {
        running: state.running,
        shutdownOnFinish: state.shutdownOnFinish,
        shutdownPending: state.shutdownPending,
        shutdownNotice: state.shutdownNotice,
        keepAwake: pilot.keepAwake,
        project,
      });
    }
    const projects = await mapLimit(projectsList, Number(appConfig.get('performance.statusConcurrency')) || 4,
      async (project) => withTrial(await getProjectStatus(project, deployConfig, { fast, force, cacheTtlMs, ...passStatsOptions }), project));
    return sendJson(res, 200, {
      running: state.running,
      shutdownOnFinish: state.shutdownOnFinish,
      shutdownPending: state.shutdownPending,
      shutdownNotice: state.shutdownNotice,
      keepAwake: pilot.keepAwake,
      projects,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/claude-usage') {
    const force = url.searchParams.get('force') === '1';
    const usage = await getClaudeUsage({ force });
    return sendJson(res, 200, usage);
  }

  if (req.method === 'GET' && url.pathname === '/api/agy-usage') {
    const force = url.searchParams.get('force') === '1';
    const usage = await getAgyUsage({ force });
    return sendJson(res, 200, usage);
  }

  if (req.method === 'GET' && url.pathname === '/api/codex-usage') {
    const force = url.searchParams.get('force') === '1';
    const usage = await getCodexUsage({ force });
    return sendJson(res, 200, usage);
  }

  if (req.method === 'GET' && url.pathname === '/api/grok-usage') {
    return sendJson(res, 200, await getGrokUsage());
  }

  if (req.method === 'GET' && url.pathname === '/api/models') {
    const force = url.searchParams.get('force') === '1';
    const models = await getAvailableModels({
      force,
      claudeModelsUrl: String(appConfig.get('integrations.anthropicModelsUrl') || ''),
      modelsCacheTtlMs: Number(appConfig.get('integrations.modelsCacheTtlMin') || 5) * 60_000,
    });
    const catalogEnabled = Boolean(appConfig.get('integrations.modelCatalogEnabled'));
    const catalog = catalogEnabled
      ? await loadModelCatalog({
          url: String(appConfig.get('integrations.modelCatalogUrl') || ''),
          ttlHours: Number(appConfig.get('integrations.modelCatalogTtlHours') || 24),
          cacheFile: MODEL_CATALOG_CACHE_FILE,
          force,
        })
      : { entries: [], source: 'disabled', fetchedAt: null };
    const savedCards = loadSavedModelCards(MODEL_CARDS_CACHE_FILE);
    const descriptions = buildModelDescriptions({
      models: models.providers,
      nativeMeta: models.meta,
      catalogEntries: catalog.entries,
      savedCards,
    });
    return sendJson(res, 200, {
      ...models,
      descriptions,
      catalog: { source: catalog.source, fetchedAt: catalog.fetchedAt, count: catalog.entries.length },
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/models/results') {
    const results = await listModelResults(RUNS_DIR, appConfig.get('behavior.modelResultsRunLimit'));
    return sendJson(res, 200, { results });
  }

  if (req.method === 'POST' && url.pathname === '/api/models/describe') {
    if (!appConfig.get('integrations.modelCardAiEnrich')) {
      return sendJson(res, 403, { error: 'L’enrichissement IA des fiches est désactivé dans les paramètres.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const id = String(body.id || '').trim();
    const key = normalizeModelKey(id);
    if (!key || key.length > 120 || !/^[a-z0-9][a-z0-9._:/-]*$/i.test(key)) {
      return sendJson(res, 400, { error: 'Identifiant de modèle invalide.' });
    }
    const label = String(body.label || id).trim().slice(0, 120);
    const models = await getAvailableModels({
      claudeModelsUrl: String(appConfig.get('integrations.anthropicModelsUrl') || ''),
      modelsCacheTtlMs: Number(appConfig.get('integrations.modelsCacheTtlMin') || 5) * 60_000,
    });
    const catalog = appConfig.get('integrations.modelCatalogEnabled')
      ? await loadModelCatalog({
          url: String(appConfig.get('integrations.modelCatalogUrl') || ''),
          ttlHours: Number(appConfig.get('integrations.modelCatalogTtlHours') || 24),
          cacheFile: MODEL_CATALOG_CACHE_FILE,
        })
      : { entries: [] };
    const savedCards = loadSavedModelCards(MODEL_CARDS_CACHE_FILE);
    const descriptions = buildModelDescriptions({
      models: models.providers,
      nativeMeta: models.meta,
      catalogEntries: catalog.entries,
      savedCards,
    });
    const descriptionEntry = descriptions[key] || {
      key,
      source: 'none',
      sourceLabel: 'Sans source externe',
      rawDescription: '',
      specs: {},
    };
    try {
      const generated = await generateAndSaveModelCard({
        id: key,
        label,
        provider: String(appConfig.get('integrations.modelCardAiProvider') || 'claude'),
        descriptionEntry,
        cacheFile: MODEL_CARDS_CACHE_FILE,
      });
      return sendJson(res, 200, { ok: true, key, entry: { ...descriptionEntry, ...generated } });
    } catch (err) {
      return sendJson(res, 502, { error: `Impossible de générer la fiche : ${err?.message || err}` });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/history') {
    const runs = await listRuns(RUNS_DIR);
    return sendJson(res, 200, { runs });
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/history/')) {
    const runId = url.pathname.slice('/api/history/'.length);
    const run = await getRun(RUNS_DIR, runId);
    if (!run) return sendJson(res, 404, { error: 'Historique introuvable.' });
    for (const s of run.queue || []) {
      if (!s.summary) s.summary = buildStepSummary(s, run.logsByStep?.[s.id] || '');
    }
    return sendJson(res, 200, { run });
  }

  if (req.method === 'GET' && url.pathname === '/api/map') {
    const project = getProjects().find((p) => p.id === url.searchParams.get('projectId'));
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    const [records, rawTasks] = await Promise.all([
      mapLimit(await listRunIds(RUNS_DIR), 4, (id) => getRun(RUNS_DIR, id)),
      fs.promises.readFile(path.join(project.path, 'scripts', 'auto-improve', 'tasks.json'), 'utf8').catch(() => '[]'),
    ]);
    let tasks = [];
    try {
      const parsed = JSON.parse(rawTasks);
      if (Array.isArray(parsed)) tasks = parsed;
    } catch {}
    const map = buildMap(records.filter(Boolean), project.id, { tasks });
    await addCommitSummaries(project.path, map.stages.flatMap((s) => s.attempts).filter((a) => a.commit));
    return sendJson(res, 200, { project: { id: project.id, name: project.name }, ...map });
  }

  if (req.method === 'GET' && url.pathname === '/api/evolution') {
    const project = getProjects().find((p) => p.id === url.searchParams.get('projectId'));
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    const rawLimit = url.searchParams.get('limit');
    const rawOffset = url.searchParams.get('offset');
    const rawAroundPass = url.searchParams.get('aroundPass');
    const parsedLimit = rawLimit !== null ? Number.parseInt(rawLimit, 10) : 100;
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(500, parsedLimit) : 100;
    const parsedOffset = rawOffset !== null ? Number.parseInt(rawOffset, 10) : 0;
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    const parsedAroundPass = rawAroundPass !== null ? Number.parseInt(rawAroundPass, 10) : null;
    const aroundPass = Number.isFinite(parsedAroundPass) && parsedAroundPass > 0 ? parsedAroundPass : null;
    const filter = url.searchParams.get('filter') || 'all';
    const q = url.searchParams.get('q') || '';
    const timelineOnly = url.searchParams.get('timelineOnly') === '1';

    const keepFull = appConfig.get('behavior.keepFullPassHistory') !== false;
    const [rawState, rawJsonl, rawTasks] = await Promise.all([
      fs.promises.readFile(path.join(project.path, '.auto-improve', 'state.json'), 'utf8').catch(() => '{}'),
      keepFull
        ? fs.promises.readFile(path.join(project.path, '.auto-improve', 'pass-history.jsonl'), 'utf8').catch(() => '')
        : Promise.resolve(''),
      fs.promises.readFile(path.join(project.path, 'scripts', 'auto-improve', 'tasks.json'), 'utf8').catch(() => '[]'),
    ]);
    let runState = {};
    let tasks = [];
    try { runState = JSON.parse(rawState) || {}; } catch {}
    try {
      const parsed = JSON.parse(rawTasks);
      if (Array.isArray(parsed)) tasks = parsed;
    } catch {}
    const evolution = buildProjectEvolution(runState, {
      jsonlEntries: parsePassHistoryJsonl(rawJsonl),
      tasks,
      includeInterrupted: Boolean(appConfig.get('behavior.countInterruptedPasses')),
      recentDays: Number(appConfig.get('behavior.passStatsRecentDays')) || 7,
      maxPoints: Number(appConfig.get('behavior.evolutionChartMaxPoints')) || 200,
      limit,
      offset,
      filter,
      q,
      timelineOnly,
      aroundPass,
    });
    return sendJson(res, 200, {
      project: { id: project.id, name: project.name, color: project.color },
      ...evolution,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/pilot') {
    const provider = url.searchParams.get('provider');
    let hint = null;
    if (pilotMode() !== 'off' && !state.running && Object.hasOwn(PROVIDER_LABELS, provider)) {
      const change = suggestSwitch(await allUsages(), provider, url.searchParams.get('model') || '', enabledProviders());
      if (change) hint = { ...change, message: switchText(change) };
    }
    return sendJson(res, 200, { mode: pilotMode(), offer: pilotOffer, hint });
  }

  if (req.method === 'POST' && url.pathname === '/api/pilot') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (body.mode !== undefined) {
      if (!PILOT_MODES.includes(body.mode)) return sendJson(res, 400, { error: 'Mode inconnu.' });
      pilot.mode = body.mode;
      setOffer(null);
    } else if (pilotOffer && body.key === pilotOffer.key) {
      const offer = pilotOffer;
      if (body.accept && !enabledProviders().includes(offer.to ?? offer.provider)) {
        setOffer(null);
        return sendJson(res, 409, { error: 'Ce moteur est désactivé dans les paramètres.' });
      }
      if (body.accept && offer.kind === 'launch') pilot.launched[offer.key] = offer.left;
      else pilot.handled.push(offer.key);
      setOffer(null);
      if (body.accept && offer.kind === 'launch') {
        const error = launchFromPilot(offer.provider);
        if (error) return sendJson(res, 409, { error });
      } else if (body.accept && offer.kind === 'switch') {
        const live = liveProviders(await cycleUsages());
        for (const step of state.queue) {
          if (step.status === 'pending' && step.provider === offer.from) switchEngine(step, offer.to, live);
        }
        if (offer.redo && state.running) state.queue.splice(state.activeStepIndex + 1, 0, offer.redo);
        broadcast('steps', { queue: state.queue });
        if (offer.redo && !state.running && !state.starting && !state.maintenance) startQueue([offer.redo]);
      }
    }
    await persistPilot();
    sendJson(res, 200, { ok: true, mode: pilotMode() });
    pilotTick().catch((err) => console.error('Pilote :', err));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/patch') {
    const project = getProjects().find((p) => p.id === url.searchParams.get('projectId'));
    const patch = project && await readPatch(project.path, url.searchParams.get('id'));
    return patch ? sendJson(res, 200, patch) : sendJson(res, 404, { error: 'Correctif introuvable.' });
  }

  if (req.method === 'POST' && url.pathname === '/api/patch-delete') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project || !await deletePatch(project.path, body.id)) return sendJson(res, 404, { error: 'Correctif introuvable.' });
    return sendJson(res, 200, { ok: true });
  }

  // Fil d'une issue (description, cadrage, enquête, plan, questions, réponses) et réponse de l'utilisateur.
  if (req.method === 'GET' && url.pathname === '/api/issue') {
    const project = getProjects().find((p) => p.id === url.searchParams.get('projectId'));
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    const result = await fetchIssueThread(project.path, url.searchParams.get('number'), { trustedOnly: appConfig.get('features.issuesDeConfiance') !== false });
    return result.error ? sendJson(res, 502, { error: result.error }) : sendJson(res, 200, result.thread);
  }

  if (req.method === 'POST' && url.pathname === '/api/issue-reply') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    const result = await postIssueReply(project.path, body.number, body.text);
    if (!result.error) invalidateProjectStatusCache(project.path);
    return result.error ? sendJson(res, 400, { error: result.error }) : sendJson(res, 200, { ok: true, url: result.url });
  }

  if (req.method === 'POST' && url.pathname === '/api/failure-analysis/issue') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const stepId = String(body.stepId || '').trim();
    const runId = body.runId ? String(body.runId).trim() : '';
    if (!stepId) return sendJson(res, 400, { error: 'Étape manquante.' });

    const runIssueCreate = async () => {
      let step = null;
      let savedRun = null;
      if (runId) {
        savedRun = await getRun(RUNS_DIR, runId);
        step = savedRun?.queue?.find((s) => s.id === stepId) || null;
      } else {
        step = state.queue.find((s) => s.id === stepId) || null;
      }
      if (!step || !step.failureAnalysis) {
        return sendJson(res, 404, { error: 'Évaluation d’échec introuvable pour cette étape.' });
      }
      if (step.failureAnalysis.issueUrl) {
        return sendJson(res, 200, {
          ok: true,
          url: step.failureAnalysis.issueUrl,
          number: step.failureAnalysis.issueNumber || null,
          alreadyCreated: true,
        });
      }
      const project = getProjects().find((p) => p.id === step.projectId);
      if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });

      const label = appConfig.get('behavior.failureAnalysisIssueLabel') || 'source:auto-improve';
      const created = await createFailureIssue({ projectPath: project.path, step, analysis: step.failureAnalysis, label });
      if (created.error) return sendJson(res, 500, { error: created.error });

      step.failureAnalysis.issueUrl = created.url;
      step.failureAnalysis.issueNumber = created.number;
      delete step.failureAnalysis.issueError;
      if (savedRun) {
        const next = saveChain.then(() => writeRecord(RUNS_DIR, savedRun), () => writeRecord(RUNS_DIR, savedRun));
        saveChain = next.catch(() => {});
        await next;
      } else {
        broadcast('steps', { queue: state.queue });
        if (state.runId) await persistRun(!state.running);
      }
      invalidateProjectStatusCache(project.path);
      return sendJson(res, 200, { ok: true, url: created.url, number: created.number });
    };

    return runId ? withRunLock(runId, runIssueCreate) : runIssueCreate();
  }

  if (url.pathname === '/api/bilan' || url.pathname.startsWith('/api/bilan/')) {
    if (appConfig.get('features.bilanAim') === false) return sendJson(res, 403, { error: 'Le bilan d’AIM est désactivé dans les paramètres.' });
    const read = async () => {
      const bilan = buildBilan(await readProjects(getProjects()), { memoire: await loadMemory(BILAN_FILE), ...bilanOptions() });
      return { ...bilan, aExpliquer: causesToExplain(bilan).length, diagnosticEnCours: Boolean(diagnosticRunning) };
    };
    if (req.method === 'GET' && url.pathname === '/api/bilan') return sendJson(res, 200, await read());
    if (req.method === 'POST' && url.pathname === '/api/bilan/diagnostic') {
      if (!await readJsonBody(req, res)) return;
      try {
        await runDiagnostic();
      } catch (err) {
        return sendJson(res, 502, { error: `Diagnostic impossible : ${err.message}` });
      }
      return sendJson(res, 200, await read());
    }
    if (req.method === 'POST' && url.pathname === '/api/bilan/regler') {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const cle = (await read()).causes.find((c) => c.cle === body.cle)?.cle;
      if (!cle) return sendJson(res, 404, { error: 'Cause introuvable.' });
      await setSettled(BILAN_FILE, cle, body.regle === true);
      return sendJson(res, 200, await read());
    }
    return sendJson(res, 404, { error: 'Route inconnue.' });
  }

  if (req.method === 'GET' && url.pathname === '/api/cure') {
    const project = getProjects().find((p) => p.id === url.searchParams.get('projectId'));
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const { debut = null, fin = null, filet = {}, testsNonLances = [], constats = [] } = JSON.parse(fs.readFileSync(path.join(project.path, '.auto-improve', 'cure.json'), 'utf8'));
      return sendJson(res, 200, { debut, fin, filet: { avant: filet.avant ?? null, apres: filet.apres ?? null, langages: filet.langages ?? [], couvertureAvant: filet.couvertureAvant ?? null, couvertureApres: filet.couvertureApres ?? null, zones: (filet.carte?.zones ?? []).filter((z) => z.essais || z.etat === 'impossible').map(({ file, fonctions = [], etat = null, note = '', avant = null, apres = null }) => ({ file, fonctions, etat, note, avant, apres })) }, testsNonLances, constats: constats.map((c) => ({ ...c, plusTard: c.etat === 'ouvert' && !c.essais && !cureTreats(c, appConfig.get('behavior.cureGraviteMin')) })) });
    } catch (err) {
      if (err?.code !== 'ENOENT') return sendJson(res, 500, { error: 'Bilan de la Cure illisible.' });
      return sendJson(res, 200, { debut: null, constats: [] });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/idea') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    let title, details;
    if (Object.hasOwn(body, 'text')) {
      if (!validateIdeaText(body.text)) {
        return sendJson(res, 400, { error: 'Décris ton idée en 1 à 4 000 caractères, sans caractère nul.' });
      }
      details = body.text;
      title = await ideaTitle({ project, text: details, provider: body.provider, model: body.model });
    } else {
      title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!title) return sendJson(res, 400, { error: 'Écris au moins un titre.' });
      details = String(body.details || '').trim().slice(0, 4000);
    }
    await runAsync('gh', ['label', 'create', 'source:auto-improve', '--color', 'EDEDED', '--force'], project.path);
    const created = await runAsync(
      'gh',
      ['issue', 'create', `--title=${title}`, `--body=${details || title}`, '--label=source:auto-improve'],
      project.path,
    );
    if (created.status !== 0) return sendJson(res, 500, { error: (created.stderr || 'gh issue create en échec').trim() });
    invalidateProjectStatusCache(project.path);
    return sendJson(res, 200, { ok: true, url: created.stdout.trim() });
  }

  // Action groupée : crée une issue GitHub identique dans chaque projet sélectionné
  // et, si demandé, met immédiatement ces issues en file d'exécution isolée.
  if (req.method === 'POST' && url.pathname === '/api/batch-issue') {
    if (!appConfig.get('features.allowBatchIssue')) {
      return sendJson(res, 403, { error: 'Les demandes multi-projets sont désactivées dans les paramètres.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const rawIds = Array.isArray(body.projectIds) ? body.projectIds : [];
    const uniqueIds = [...new Set(rawIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
    if (uniqueIds.length === 0) {
      return sendJson(res, 400, { error: 'Sélectionne au moins un projet.' });
    }
    const maxProjects = Number(appConfig.get('behavior.batchIssueMaxProjects')) || 10;
    if (uniqueIds.length > maxProjects) {
      return sendJson(res, 400, { error: `Tu peux sélectionner au maximum ${maxProjects} projet(s) par lot.` });
    }
    if (!validateIdeaText(body.text)) {
      return sendJson(res, 400, { error: 'Décris la correction en 1 à 4 000 caractères, sans caractère nul.' });
    }
    const runNow = Boolean(body.runNow);
    if (runNow && (state.running || state.starting || state.maintenance)) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours. Décoche « Lancer immédiatement » pour créer les issues seulement.' });
    }
    if (runNow && state.shutdownPending) {
      return sendJson(res, 409, { error: 'Une extinction du PC est programmée. Annule-la d’abord.' });
    }

    const projects = getProjects();
    const targets = uniqueIds.map((id) => projects.find((p) => p.id === id)).filter(Boolean);
    if (targets.length === 0) {
      return sendJson(res, 404, { error: 'Aucun projet sélectionné n’a été trouvé.' });
    }

    const rawTitle = typeof body.title === 'string' ? body.title.replace(/[\0\r\n\u0085\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    const title = rawTitle || await ideaTitle({ project: targets[0], text: body.text, provider: body.provider, model: body.model });
    const label = sanitizeIssueLabel(appConfig.get('behavior.batchIssueLabel'));
    const batchId = randomUUID().slice(0, 8);
    const issueBody = `${body.text.trim()}\n\n---\n_Lot Auto-Improve Master : \`${batchId}\`_`;

    const results = [];
    const okIds = [];
    const perProject = {};

    for (const project of targets) {
      await runAsync('gh', ['label', 'create', label, '--color', 'EDEDED', '--force'], project.path);
      const created = await runAsync(
        'gh',
        ['issue', 'create', `--title=${title}`, `--body=${issueBody}`, `--label=${label}`],
        project.path,
      );
      if (created.status !== 0) {
        results.push({
          projectId: project.id,
          projectName: project.name,
          ok: false,
          error: (created.stderr || created.stdout || 'gh issue create en échec').trim(),
        });
        continue;
      }
      const issueUrl = created.stdout.trim();
      const issueNumber = parseIssueNumberFromUrl(issueUrl);
      invalidateProjectStatusCache(project.path);
      results.push({
        projectId: project.id,
        projectName: project.name,
        ok: true,
        url: issueUrl,
        issueNumber,
      });
      if (issueNumber) {
        okIds.push(project.id);
        perProject[project.id] = { specificIssue: issueNumber };
      }
    }

    const createdCount = results.filter((r) => r.ok).length;
    let started = false;
    let queuedCount = 0;
    let queueError = '';

    if (runNow && okIds.length > 0) {
      if (state.running || state.starting || state.maintenance || state.shutdownPending) {
        queueError = 'Une autre opération a démarré pendant la création des issues. Lance-les depuis le tableau de bord.';
      } else {
        state.starting = true;
        try {
          const defaultBypass = Boolean(appConfig.get('features.defaultBypassPipeline') ?? true);
          const queue = buildQueue({
            projects: okIds,
            perProject,
            provider: body.provider,
            model: body.model,
            review: body.review,
            reviewProvider: body.reviewProvider,
            reviewModel: body.reviewModel,
            enabledProviders: enabledProviders(),
            bypassPipeline: body.bypassPipeline !== undefined ? Boolean(body.bypassPipeline) : defaultBypass,
            engines: body.engines,
            dryRun: body.dryRun,
          }, projects);
          if (queue.some((step) => !allowedStep(step))) {
            queueError = 'Un moteur IA sélectionné est désactivé dans les paramètres.';
          } else if (queue.length > 0) {
            if (pilotOffer) setOffer(null);
            startQueue(queue);
            started = true;
            queuedCount = queue.length;
          }
        } finally {
          state.starting = false;
        }
      }
    }

    return sendJson(res, createdCount > 0 ? 200 : 502, {
      ok: createdCount > 0,
      batchId,
      title,
      label,
      results,
      createdCount,
      started,
      queuedCount,
      error: createdCount === 0
        ? 'Impossible de créer les issues GitHub sur les projets sélectionnés.'
        : queueError,
    });
  }

  // Interrupteur « Empêcher la veille » : bloque la mise en veille tant que l'outil tourne, même au repos.
  if (req.method === 'POST' && url.pathname === '/api/keep-awake') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    pilot.keepAwake = Boolean(body.enabled);
    if (pilot.keepAwake) keepAwake();
    else if (!state.running) allowSleep();
    await persistPilot();
    return sendJson(res, 200, { ok: true, enabled: pilot.keepAwake });
  }

  if (req.method === 'POST' && url.pathname === '/api/shutdown-on-finish') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    state.shutdownOnFinish = Boolean(body.enabled);
    broadcast('shutdown_changed', { enabled: state.shutdownOnFinish });
    return sendJson(res, 200, { ok: true, enabled: state.shutdownOnFinish });
  }

  if (req.method === 'POST' && url.pathname === '/api/shutdown') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (state.running || state.starting || state.maintenance || shuttingDown) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours.' });
    }
    if (state.shutdownPending) {
      return sendJson(res, 409, { error: 'Une extinction du PC est déjà programmée.' });
    }
    const shutdownRes = schedulePcShutdown();
    const delaySeconds = process.platform === 'win32' ? 15 : 60;
    state.shutdownPending = shutdownRes.ok;
    state.shutdownNotice = shutdownRes.ok
      ? (process.platform === 'win32'
        ? 'Extinction du PC programmée dans 15 secondes.'
        : 'Extinction du PC programmée dans 1 minute.')
      : `Échec de l'extinction du PC : ${shutdownRes.error}`;
    broadcast('shutdown_status', {
      triggered: shutdownRes.ok,
      error: shutdownRes.error,
      delaySeconds,
      message: state.shutdownNotice,
    });
    if (!shutdownRes.ok) {
      return sendJson(res, 500, { ok: false, error: shutdownRes.error });
    }
    return sendJson(res, 200, { ok: true, delaySeconds, message: state.shutdownNotice });
  }

  if (req.method === 'POST' && url.pathname === '/api/shutdown-cancel') {
    const cancelRes = cancelPcShutdown();
    if (!cancelRes.ok) {
      return sendJson(res, 500, { ok: false, error: cancelRes.error });
    }
    state.shutdownPending = false;
    state.shutdownNotice = "Extinction du PC annulée par l'utilisateur.";
    broadcast('shutdown_status', {
      triggered: false,
      cancelledByUser: true,
      message: state.shutdownNotice,
    });
    return sendJson(res, 200, { ok: true });
  }

  function runningStepsForCleanup() {
    const running = state.queue.filter((s) => s.status === 'running');
    if (running.length === 0 && state.activeStepIndex >= 0 && state.queue[state.activeStepIndex]) {
      running.push(state.queue[state.activeStepIndex]);
    }
    return running;
  }

  function shutdownActiveServer() {
    return shutdownServer({
      server,
      clients,
      saveTimer,
      pilotTimer,
      sseHeartbeatTimer,
      persistRun: () => (state.running && state.runId ? persistRun(false) : undefined),
      allowSleep,
      activeChild: state.activeChild,
      activeChildren: state.activeChildren.values(),
      activeStep: state.queue[state.activeStepIndex],
      activeSteps: runningStepsForCleanup(),
      runAsync,
      removeRunLock,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/server/stop') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (shuttingDown) return sendJson(res, 409, { error: 'Arrêt du serveur déjà en cours.' });
    shuttingDown = true;
    state.stopRequested = true;
    sendJson(res, 200, { ok: true });
    setTimeout(async () => {
      await shutdownActiveServer();
      process.exit(0);
    }, 50).unref();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/server/restart') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (shuttingDown) return sendJson(res, 409, { error: 'Redémarrage du serveur déjà en cours.' });
    shuttingDown = true;
    state.stopRequested = true;
    const nextPort = Number(process.env.PORT || PORT);
    sendJson(res, 200, { ok: true, bootId: SERVER_BOOT_ID, port: nextPort });
    setTimeout(async () => {
      await shutdownActiveServer();
      spawnDetachedServer({
        execPath: process.execPath,
        entryFile: fileURLToPath(import.meta.url),
        cwd: HERE,
        env: process.env,
      });
      process.exit(0);
    }, 50).unref();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/run') {
    if (state.running || state.starting || state.maintenance || shuttingDown) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours.' });
    }
    if (state.shutdownPending) {
      return sendJson(res, 409, { error: 'Une extinction du PC est programmée. Annule-la d’abord.' });
    }
    state.starting = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const defaultBypass = Boolean(appConfig.get('features.defaultBypassPipeline') ?? true);
      let directFailures = [];
      let ignoredIssues = 0;
      const directIssueFix = body.directIssueFix === true;
      const projects = getProjects();
      if (directIssueFix) {
        if (appConfig.get('features.allowDirectIssueFix') === false) {
          return sendJson(res, 403, { error: 'La correction directe est désactivée dans les paramètres.' });
        }
        const issue = body.specificIssue;
        if (issue !== undefined && (!Number.isSafeInteger(issue) || issue < 1 || body.projects?.length !== 1)) {
          return sendJson(res, 400, { error: 'Choisis un numéro d’issue valide dans un seul projet.' });
        }
        const selected = projects.filter((p) => Array.isArray(body.projects) && body.projects.includes(p.id));
        const found = await Promise.all(selected.map(async (p) => {
          if (issue) return [p.id, { issueNumbers: [issue] }];
          const result = await runAsync('gh', OPEN_ISSUES_ARGS, p.path, { timeoutMs: 60000 });
          if (result.status !== 0) return [p.id, { error: p.name }];
          const { numbers, ignored } = parseOpenIssues(result.stdout, { trustedOnly: appConfig.get('features.issuesDeConfiance') !== false });
          ignoredIssues += ignored.length;
          return [p.id, { issueNumbers: numbers }];
        }));
        directFailures = found.flatMap(([, entry]) => entry.error ? [entry.error] : []);
        const perProject = Object.fromEntries(found.filter(([, entry]) => !entry.error));
        // Ce lancement ne contient que les issues relevées au moment du clic.
        Object.assign(body, {
          projects: Object.keys(perProject), perProject, catalogIterations: 0, runIssues: false,
          runPrs: false, specificTask: null, retryPatch: null, fixPr: null, bypassPipeline: true,
        });
      }
      const defaultBalancePasses = Boolean(appConfig.get('features.defaultBalancePasses') ?? false);
      const balancePasses = body.balancePasses !== undefined ? Boolean(body.balancePasses) : defaultBalancePasses;
      const passCounts = balancePasses ? readProjectPassCounts(projects) : null;
      const runParams = {
        ...body,
        directIssueFix,
        reviewProvider: body.reviewProvider ?? appConfig.get('behavior.defaultReviewProvider'),
        reviewModel: body.reviewModel ?? appConfig.get('behavior.defaultReviewModel'),
        enabledProviders: enabledProviders(),
        bypassPipeline: body.bypassPipeline !== undefined ? Boolean(body.bypassPipeline) : defaultBypass,
        balancePasses,
        ...(passCounts && { passCounts }),
        mode: body.mode === 'cure' ? 'cure' : 'entretien',
        ...(body.mode === 'cure' && { cure: cureSettings(body, projects) }),
      };
      if (runParams.mode === 'cure' && appConfig.get('features.cure') === false) {
        return sendJson(res, 403, { error: 'La Cure est désactivée dans les paramètres.' });
      }
      // La simulation et les lancements ciblés ne bouclent jamais.
      const single = directIssueFix || runParams.mode === 'cure' || runParams.dryRun || runParams.fixPr || runParams.specificIssue || runParams.specificTask || runParams.retryPatch;
      const stop = single ? null : parseUntil(runParams.until);
      if (stop?.error) return sendJson(res, 400, { error: stop.error });
      const run = stop && new UntilRun(stop.until, runParams, projects);
      const queue = run ? run.start() : buildQueue(runParams, projects);
      const warning = [
        directFailures.length && `Impossible de lister les issues de ${directFailures.join(', ')}.`,
        ignoredIssues && `${ignoredIssues} issue${ignoredIssues > 1 ? 's' : ''} laissée${ignoredIssues > 1 ? 's' : ''} de côté : écrite${ignoredIssues > 1 ? 's' : ''} par une personne extérieure au dépôt (Paramètres › Issues de confiance seulement).`,
      ].filter(Boolean).join(' ');
      if (queue.length === 0) {
        return sendJson(res, 400, { error: warning || (directIssueFix ? 'Aucune issue ouverte à corriger.' : 'Aucune étape sélectionnée.') });
      }
      if (queue.some((step) => !allowedStep(step))) {
        return sendJson(res, 400, { error: 'Un moteur IA sélectionné est désactivé dans les paramètres.' });
      }
      const unreadable = run && checkReadable(stop.until, queue, await allUsages(true));
      if (unreadable) return sendJson(res, 400, { error: unreadable });
      // Seul un cycle complet et réel sert de modèle au pilote.
      if (!single) {
        // Le pilote rejoue un seul tour : une date de fin passée n'aurait plus de sens.
        const { until, ...replay } = runParams;
        pilot.lastRun = replay;
        persistPilot();
      }
      if (pilotOffer) setOffer(null);
      startQueue(queue, run);
      return sendJson(res, 200, { ok: true, count: queue.length, warning });
    } finally {
      state.starting = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/skip-step') {
    if (appConfig.get('features.allowSkipStep') === false) {
      return sendJson(res, 403, { error: 'Le passage d’étape est désactivé dans les paramètres.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const step = state.running && state.queue.find((s) => s.id === body.stepId && s.skipToken === body.skipToken);
    const child = step && state.activeChildren.get(step.id);
    if (!step || step.status !== 'running' || !step.canSkip || !child?.pid || (step.kind !== 'prs' && !child.connected) || state.stopRequested) {
      return sendJson(res, 409, { error: 'Cette étape ne peut plus être interrompue.' });
    }
    if (!step.skipRequested) {
      step.skipRequested = true;
      if (step.kind === 'prs') await killChildProcess(child);
      else child.send('passer-etape', (error) => {
        if (error && step.status === 'running') {
          step.skipRequested = false;
          step.canSkip = false;
          broadcast('steps', { queue: state.queue });
        }
      });
      broadcast('steps', { queue: state.queue });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/stop') {
    const body = await readBody(req).catch(() => ({}));
    state.stopRequested = true;
    if (body.force) {
      const activeSteps = runningStepsForCleanup();
      for (const step of activeSteps) {
        if (step.status === 'running') step.forceStopped = true;
      }
      const children = [...new Set([...state.activeChildren.values(), ...(state.activeChild ? [state.activeChild] : [])])];
      const cleanup = (async () => {
        await Promise.allSettled(children.map((child) => killChildProcess(child)));
        const unlockedPaths = new Set();
        for (const activeStep of activeSteps) {
          if (!activeStep?.projectPath || activeStep.kind === 'prs' || activeStep.kind === 'deploy') continue;
          if (unlockedPaths.has(activeStep.projectPath)) continue;
          unlockedPaths.add(activeStep.projectPath);
          await removeRunLock(activeStep.projectPath).catch((err) => {
            console.error(`Impossible de supprimer le verrou d'exécution de ${activeStep.projectId} :`, err);
          });
        }
      })();
      state.forceStopCleanups.add(cleanup);
      try {
        await cleanup;
      } finally {
        state.forceStopCleanups.delete(cleanup);
      }
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/add') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const result = await addSubagent(project.path, body.subagent);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible d’ajouter le sous-agent.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/update') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const result = await updateSubagent(project.path, body.id, body.subagent);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible de modifier le sous-agent.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/delete') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const result = await deleteSubagent(project.path, body.id);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible de supprimer le sous-agent.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/move') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const result = await moveSubagent(project.path, body.id, body.direction);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible de déplacer le sous-agent.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/generate') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const subagent = await generateSubagentWithAI({
        project,
        description: body.description,
        provider: body.provider,
        model: body.model,
      });
      return sendJson(res, 200, { subagent });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible de générer le sous-agent.' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/tool-update') {
    const force = url.searchParams.get('force') === '1';
    const rawCacheMin = appConfig.get('performance.updateCheckCacheMin');
    const cacheMin = Number.isFinite(Number(rawCacheMin)) ? Math.max(0, Number(rawCacheMin)) : 15;
    const fetchRemote = force || !state.lastUpdateCheck || cacheMin === 0 || (Date.now() - state.lastUpdateCheckAt > cacheMin * 60_000);
    const result = await checkToolUpdate(HERE, { fetchRemote });
    if (!result.error) {
      state.lastUpdateCheck = result;
      if (fetchRemote) {
        state.lastUpdateCheckAt = Date.now();
      }
    }
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/tool-update/apply') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const result = await applyToolUpdate(HERE);
      state.lastUpdateCheck = null;
      state.lastUpdateCheckAt = 0;
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Impossible d’appliquer la mise à jour.' });
    } finally {
      state.maintenance = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/tool-update/sync-runners') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const r = await runAsync(process.execPath, ['scripts/sync-runners.mjs'], HERE);
      return sendJson(res, r.status === 0 ? 200 : 500, {
        ok: r.status === 0,
        output: (r.stdout || r.stderr || '').trim(),
      });
    } finally {
      state.maintenance = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/tool-update/restart') {
    if (state.running || state.starting || state.maintenance || shuttingDown) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    shuttingDown = true;
    sendJson(res, 200, { ok: true, restarting: true });
    setTimeout(async () => {
      await shutdownActiveServer();
      spawnDetachedServer({
        execPath: process.execPath,
        entryFile: fileURLToPath(import.meta.url),
        cwd: HERE,
        env: process.env,
      });
      process.exit(0);
    }, 50).unref();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/reset') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
      const r = await runAsync('node', ['scripts/auto-improve/run.mjs', '--reset'], project.path);
      return sendJson(res, r.status === 0 ? 200 : 500, {
        ok: r.status === 0,
        output: (r.stdout || r.stderr || '').trim(),
      });
    } finally {
      state.maintenance = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/open-folder') {
    if (req.headers.origin !== new URL('http://' + req.headers.host).origin) {
      return sendJson(res, 403, { error: 'L’origine doit correspondre à l’adresse locale du tableau de bord.' });
    }
    if (!appConfig.get('features.showOpenFolderButton')) {
      return sendJson(res, 403, { error: 'L’ouverture du dossier local est désactivée dans les paramètres.' });
    }
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    try {
      const result = await openLocalFolder(project.path);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err?.status || 500, { error: err?.message || 'Impossible d’ouvrir le dossier local.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/remove-lock') {
    const body = await readJsonBody(req, res);
    if (!body) return;
    const project = getProjects().find((p) => p.id === body.projectId);
    if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
    const projectRunning = state.running && state.queue.some((s) => s.status === 'running' && s.projectId === project.id);
    if (projectRunning) {
      return sendJson(res, 409, { error: 'Impossible : une étape est actuellement en cours sur ce projet.' });
    }
    try {
      const result = await removeRunLock(project.path);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err?.message || 'Impossible de supprimer run.lock.' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/commit') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
      const branchCheck = await ensureWorkBranch(project.path, { autoCheckout: false, branch: workBranch(project) });
      if (!branchCheck.ok) {
        return sendJson(res, 400, { error: branchCheck.error });
      }
      const statusRes = await runAsync('git', ['status', '--porcelain'], project.path);
      if (statusRes.status !== 0 || !statusRes.stdout.trim()) {
        return sendJson(res, 400, { error: 'Aucune modification à commiter.' });
      }
      const msgCheck = validateCommitMessage(body.message, 'chore: sauvegarde locale avant auto-improve');
      if (!msgCheck.ok) {
        return sendJson(res, 400, { error: msgCheck.error });
      }
      const addRes = await runAsync('git', ['add', '-A'], project.path);
      if (addRes.status !== 0) {
        return sendJson(res, 500, { error: (addRes.stderr || addRes.stdout || 'git add en échec').trim() });
      }
      const commitRes = await runAsync('git', ['commit', '-m', msgCheck.message], project.path);
      return sendJson(res, commitRes.status === 0 ? 200 : 500, {
        ok: commitRes.status === 0,
        output: (commitRes.stdout || commitRes.stderr || '').trim(),
        error: commitRes.status === 0 ? undefined : (commitRes.stderr || commitRes.stdout || 'git commit en échec').trim(),
      });
    } finally {
      state.maintenance = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/pr-merge') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
      const result = await mergePr(project.path, body.number, body.method || 'merge');
      if (result.ok) invalidateProjectStatusCache(project.path);
      return sendJson(res, result.ok ? 200 : 400, result);
    } finally {
      state.maintenance = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/push') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Impossible pendant une exécution ou une opération de maintenance.' });
    }
    state.maintenance = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return sendJson(res, 404, { error: 'Projet introuvable.' });
      const branchCheck = await ensureWorkBranch(project.path, { autoCheckout: false, branch: workBranch(project) });
      if (!branchCheck.ok) {
        return sendJson(res, 400, { error: branchCheck.error });
      }
      const pushRes = await runAsync('git', ['push', 'origin', workBranch(project)], project.path, { timeoutMs: 60000 });
      return sendJson(res, pushRes.status === 0 ? 200 : 500, {
        ok: pushRes.status === 0,
        output: (pushRes.stdout || pushRes.stderr || '').trim(),
        error: pushRes.status === 0 ? undefined : (pushRes.stderr || pushRes.stdout || 'git push en échec').trim(),
      });
    } finally {
      state.maintenance = false;
    }
  }

  async function prepareDeployItem(rawItem) {
    const project = getProjects().find((p) => p.id === rawItem?.projectId);
    if (!project) return { status: 404, error: 'Projet introuvable.' };
    if (!project.deployType || project.deployType === 'none') {
      return { status: 400, error: `${project.name} n’a pas de déploiement configuré.` };
    }
    const statusRes = await runAsync('git', ['status', '--porcelain'], project.path);
    if (statusRes.status !== 0 || statusRes.stdout.trim()) {
      return { status: 400, error: `${project.name} : des modifications non commitées existent, commite-les d'abord.` };
    }
    const deployment = await checkDeployment(project, deployConfig);
    if (!deployment.state.eligible) return { status: 409, error: `${project.name} : ${deployment.state.message}` };
    let version = null;
    if (project.deployType === 'yunohost' && deployment.state.code !== 'retry') {
      version = String(rawItem?.version || '').trim().replace(/^v/, '');
      if (!/^\d+\.\d+\.\d+$/.test(version)) {
        return { status: 400, error: `${project.name} : version invalide (format attendu : X.Y.Z, ex. 0.3.1).` };
      }
    }
    const branchCheck = await ensureWorkBranch(project.path, { autoCheckout: true, branch: workBranch(project) });
    if (!branchCheck.ok) {
      return { status: 400, error: `${project.name} : ${branchCheck.error}` };
    }
    if (project.deployType === 'yunohost' && project.ynhPath && fs.existsSync(project.ynhPath)) {
      const ynhCheck = await ensureWorkBranch(project.ynhPath, { autoCheckout: true, branch: project.ynhBranch || 'main' });
      if (!ynhCheck.ok) {
        return { status: 400, error: `${project.name} (dépôt YunoHost) : ${ynhCheck.error}` };
      }
    }
    return { item: { project, version, deployment } };
  }

  if (req.method === 'POST' && url.pathname === '/api/deploy') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours.' });
    }
    state.starting = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const prepared = await prepareDeployItem(body);
      if (prepared.error) return sendJson(res, prepared.status, { error: prepared.error });
      const { project, version, deployment } = prepared.item;
      executeDeploy(project, version, deployment).catch((err) => {
        console.error('Erreur lors du déploiement :', err);
      });
      return sendJson(res, 200, { ok: true });
    } finally {
      state.starting = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/deploy-batch') {
    if (appConfig.get('features.allowBatchDeploy') === false) {
      return sendJson(res, 403, { error: 'Le déploiement groupé est désactivé dans les paramètres.' });
    }
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours.' });
    }
    state.starting = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!rawItems.length) {
        return sendJson(res, 400, { error: 'Aucun projet sélectionné pour le déploiement.' });
      }
      const seen = new Set();
      const items = [];
      for (const rawItem of rawItems) {
        const id = String(rawItem?.projectId || '');
        if (!id || seen.has(id)) {
          return sendJson(res, 400, { error: 'Liste de projets invalide ou contenant des doublons.' });
        }
        seen.add(id);
        const prepared = await prepareDeployItem(rawItem);
        if (prepared.error) return sendJson(res, prepared.status, { error: prepared.error });
        items.push(prepared.item);
      }
      executeDeployBatch(items).catch((err) => {
        console.error('Erreur lors du déploiement groupé :', err);
      });
      return sendJson(res, 200, { ok: true, count: items.length });
    } finally {
      state.starting = false;
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/wrapup') {
    try {
      const plans = await planWrapup(HERE, getProjects(), deployConfig);
      return sendJson(res, 200, { plans, busy: state.running || state.starting || state.maintenance });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/wrapup') {
    if (state.running || state.starting || state.maintenance) {
      return sendJson(res, 409, { error: 'Une opération est déjà en cours.' });
    }
    if (state.shutdownPending) {
      return sendJson(res, 409, { error: 'Une extinction du PC est programmée. Annule-la d’abord.' });
    }
    state.starting = true;
    try {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const projects = getProjects();
      const choices = Array.isArray(body.projects) ? body.projects : [];
      const items = [];
      for (const c of choices) {
        const project = projects.find((p) => p.id === c?.id);
        if (!project) continue;
        items.push({
          project,
          choice: {
            commit: Boolean(c.commit),
            message: String(c.message || '').slice(0, 500),
            fingerprint: String(c.fingerprint || ''),
            deploy: Boolean(c.deploy),
            version: String(c.version || ''),
          },
        });
      }
      if (!items.length) return sendJson(res, 400, { error: 'Aucun projet sélectionné.' });
      if (body.shutdown) {
        state.shutdownOnFinish = true;
        broadcast('shutdown_changed', { enabled: true });
      }
      executeWrapup(items).catch((err) => console.error('Erreur pendant la fin de journée :', err));
      return sendJson(res, 200, { ok: true, count: items.length });
    } finally {
      state.starting = false;
    }
  }

  // Static files
  const staticAliases = { '/': 'index.html', '/about': 'about.html', '/a-propos': 'about.html' };
  const reqPath = staticAliases[url.pathname] || url.pathname.replace(/^\/+/, '');
  let filePath = path.resolve(PUBLIC_DIR, reqPath);
  const rel = path.relative(PUBLIC_DIR, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath);
  res.writeHead(200, {
    ...securityHeaders({ html: ext === '.html' }),
    'Content-Type': MIME[ext] || 'application/octet-stream',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('Erreur serveur non gérée :', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Erreur interne du serveur.' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  // Ici seulement : le port est à nous, donc aucun autre serveur n'écrit ces cycles.
  recoverRuns(RUNS_DIR)
    .then((n) => { if (n) console.log(`${n} cycle(s) interrompu(s) récupéré(s) dans l'historique.`); })
    .catch((err) => console.error('Récupération de l’historique impossible :', err));
  schedulePilotTimer();
  scheduleSseHeartbeat();
  telemetry.start(); // n'envoie rien sans accord
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`Auto-Improve Master prêt sur ${url}`);
  if (!process.argv.includes('--no-open') && process.env.AIM_NO_OPEN !== '1') {
    const opener = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] || ['xdg-open', [url]];
    const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' });
    child.on('error', () => {}); // Pas de navigateur (serveur, WSL…) : l'adresse est affichée ci-dessus.
    child.unref();
  }
});
