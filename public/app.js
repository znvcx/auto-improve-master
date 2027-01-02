const $ = (id) => document.getElementById(id);
const projectsEl = $('projects');
const poolsEl = $('pools');
const teamEl = $('team-picker');
const pickerEl = $('model-picker');
const workSummary = $('work-summary');
const runForm = $('run-form');
const formError = $('form-error');
const catalogInput = $('catalog-iterations');
const maxIssuesInput = $('max-issues');
const runIssuesInput = $('run-issues');
const bypassPipelineInput = $('bypass-pipeline');
const runPrsInput = $('run-prs');
const balancePassesInput = $('balance-passes');
const dryRunInput = $('dry-run');
const shutdownInput = $('shutdown');
const keepAwakeInput = $('keep-awake');
const reviewInput = $('review');
const reviewProviderInput = $('review-provider');
const reviewModelInput = $('review-model');
const untilTypeInput = $('until-type');
const untilAtInput = $('until-at');
const untilWindowInput = $('until-window');
const stepsList = $('steps-list');
const progressEl = $('progress');
const pipelineProgress = $('pipeline-progress');
const logZone = $('log-zone');
const logOutput = $('log-output');
const selectedStepLabel = $('selected-step-label');
const selectedStepIssue = $('selected-step-issue');
const logStreams = $('log-streams');
const sseStatus = $('sse-status');
const btnStart = $('btn-start');
const btnCancelShutdown = $('btn-cancel-shutdown');
const btnStop = $('btn-stop');
const btnKill = $('btn-kill');
const btnRefresh = $('btn-refresh');
const btnToolUpdate = $('btn-tool-update');
const toolUpdateBanner = $('update-banner');
const updateBannerTitle = $('update-banner-title');
const updateBannerDetail = $('update-banner-detail');
const updateBannerActions = $('update-banner-actions');
const btnHistory = $('btn-history');
const btnTheme = $('btn-theme');
const btnRestartServer = $('btn-restart-server');
const btnStopServer = $('btn-stop-server');
const btnShutdownPc = $('btn-shutdown-pc');
const btnAutoscroll = $('btn-autoscroll');
const btnAllLogs = $('btn-all-logs');
const btnCopyLogs = $('btn-copy-logs');
const btnDownloadLogs = $('btn-download-logs');
const tasksModal = $('tasks-modal');
const tasksModalTitle = $('tasks-modal-title');
const tasksModalSubtitle = $('tasks-modal-subtitle');
const tasksModalBody = $('tasks-modal-body');
const tasksModalClose = $('tasks-modal-close');
const tasksFilter = $('tasks-filter');
const btnSubagentNew = $('btn-subagent-new');
const btnSubagentAi = $('btn-subagent-ai');
const subagentEditor = $('subagent-editor');
const subagentAiBox = $('subagent-ai-box');
const subagentAiDesc = $('subagent-ai-desc');
const btnSubagentGenerate = $('btn-subagent-generate');
const subagentAiStatus = $('subagent-ai-status');
const subagentForm = $('subagent-form');
const saTitle = $('sa-title');
const saArea = $('sa-area');
const saId = $('sa-id');
const saScope = $('sa-scope');
const saFocus = $('sa-focus');
const saSensitive = $('sa-sensitive');
const subagentFormError = $('subagent-form-error');
const btnSubagentCancel = $('btn-subagent-cancel');
const btnSubagentSave = $('btn-subagent-save');
const historyModal = $('history-modal');
const historyModalBody = $('history-modal-body');
const historyModalClose = $('history-modal-close');
const historyModalError = $('history-modal-error');
const statusBanner = $('status-banner');
const statusHeadline = $('status-headline');
const statusSubline = $('status-subline');
const statusTimer = $('status-timer');
const tokenUsageContent = $('token-usage-content');

const STORE_KEY = 'aim.prefs';
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
}
const prefs = loadPrefs();

let projectsData = [];
let projectOrder = Array.isArray(prefs.order) ? prefs.order : [];
const excluded = new Set(prefs.excluded || []);
const expanded = new Set();
const openLists = new Map(); // listes d'issues et de PR dépliées ou repliées à la main, par projet
let openItemsByDefault = false;
let allQuotaDetails = false;
let modelsShown = 4; // modèles visibles d'emblée ; 0 : tous
let allModelsOpen = false;
const perProjectOverrides = { ...(prefs.overrides || {}) };
let modalProjectId = null;
let editingSubagentId = null;
let queue = [];
let waiting = null;
let stopReason = null;
let logsByStep = {};
let selectedStepId = null;
let autoScroll = true;
let isRunning = false;
let shutdownPending = false;
let shutdownNotice = null;
let runStartedAt = null;
let timerInterval = null;
let logRenderRaf = null;
let eventSource = null;
let claudeUsageData = null;
let agyUsageData = null;
let codexUsageData = null;
let grokUsageData = null;
let tokenUsageByModel = {};
let recentRuns = [];
const removedLockProjects = new Set();
let availableModels = {
  defaults: { claude: 'sonnet', agy: 'gemini-4-hydrogen-medium', codex: 'gpt-6.2-sol:medium', grok: 'grok-4.7:medium' },
  providers: {
    claude: [{ id: 'sonnet', label: 'Claude Sonnet (défaut)' }],
    agy: [{ id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' }],
    codex: [{ id: 'gpt-6.2-sol:medium', label: 'GPT-6.2-Sol (Medium)' }],
    grok: [{ id: 'grok-4.7:medium', label: 'Grok 4.7 (Medium)' }],
  },
};

/* Une carte par abonnement. Chez agy, les modèles Claude ont leur propre quota : la carte affiche celui du modèle choisi. */
const POOLS = [
  { key: 'claude', name: 'Claude', via: 'claude', provider: 'claude' },
  { key: 'agy', name: 'Gemini (AGY)', via: 'agy', provider: 'agy' },
  { key: 'codex', name: 'ChatGPT', via: 'codex', provider: 'codex' },
  { key: 'grok', name: 'Grok', via: 'grok', provider: 'grok' },
];
let allowedPools = POOLS;
let reviewProviderChoice = prefs.reviewProvider;
let reviewModelChoice = prefs.reviewModel;
let reviewDefaults = {};
const modelByPool = { ...(prefs.models || {}) };
// Modèles entre lesquels répartir le travail ; actif à partir de deux.
let team = Array.isArray(prefs.team) ? prefs.team.filter((m) => POOLS.some((p) => p.key === m?.pool) && m.model) : [];
// Anciennes préférences : Gemini et « Claude & GPT » formaient deux cartes distinctes.
if (prefs.pool === 'gemini' || prefs.pool === 'third') modelByPool.agy ??= modelByPool[prefs.pool];
let pool = POOLS.some((p) => p.key === prefs.pool) ? prefs.pool : (prefs.pool ? 'agy' : 'claude');

if (prefs.catalog !== undefined) catalogInput.value = prefs.catalog;
if (prefs.maxIssues !== undefined) maxIssuesInput.value = prefs.maxIssues;
if (prefs.runIssues !== undefined) runIssuesInput.checked = prefs.runIssues;
if (prefs.bypassPipeline !== undefined && bypassPipelineInput) bypassPipelineInput.checked = Boolean(prefs.bypassPipeline);
if (prefs.runPrs !== undefined) runPrsInput.checked = prefs.runPrs;
if (prefs.balancePasses !== undefined && balancePassesInput) balancePassesInput.checked = Boolean(prefs.balancePasses);

reviewInput.checked = Boolean(prefs.review);


/* Prochaine occurrence de l'heure mémorisée (07:00 par défaut), au format du champ datetime-local. */
function nextClock(clock = '07:00') {
  const [h, m] = clock.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d <= new Date()) d.setDate(d.getDate() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(h)}:${pad(m)}`;
}

untilTypeInput.value = prefs.untilType || 'count';
untilWindowInput.value = prefs.untilWindow || window.__defaultUntilWindow || '7d';
untilAtInput.value = nextClock(prefs.untilClock);

const UNTIL_HELP = {
  time: 'Un tour après l’autre. Si un quota se vide, attend sa remise à zéro. L’étape commencée avant l’heure se termine.',
  '5h': 'Un tour après l’autre jusqu’à 0 % sur 5 heures (ou jusqu’à sa remise à zéro).',
  '7d': 'Vide la fenêtre de 5 heures, attend sa remise à zéro, reprend, jusqu’à 0 % sur la semaine.',
  'pace-5h': 'Continue tant que le % de tokens restants dépasse le % de temps restant sur 5 heures.',
  'pace-7d': 'Continue tant que le % de tokens restants dépasse le % de temps restant sur 7 jours (attend la fenêtre 5 h si besoin).',
};

/* Objectif du lancement : seuls les réglages utiles à cet objectif restent visibles. Le programme (plan.js) l'explique. */
const RUN_MODES = ['entretien', 'cure', 'issues'];
const cureInput = $('cure-corrections');
const cureResumeInput = $('cure-reprise');
let runMode = RUN_MODES.includes(prefs.mode) ? prefs.mode : 'entretien';
if (prefs.cureCorrections !== undefined) cureInput.value = prefs.cureCorrections;
if (prefs.cureReprise !== undefined) cureResumeInput.checked = prefs.cureReprise === true;

function renderMode() {
  for (const btn of document.querySelectorAll('[data-run-mode]')) btn.setAttribute('aria-pressed', String(btn.dataset.runMode === runMode));
  for (const el of document.querySelectorAll('[data-modes]')) el.hidden = !el.dataset.modes.split(' ').includes(runMode);
  if (runMode === 'entretien') renderUntil();
}

function setRunMode(mode) {
  if (!RUN_MODES.includes(mode)) return;
  runMode = mode;
  renderMode();
}

function renderUntil() {
  const type = untilTypeInput.value;
  const usesWindow = type === 'quota' || type === 'pace';
  untilAtInput.hidden = type !== 'time';
  untilWindowInput.hidden = !usesWindow;
  $('passes-field').hidden = type !== 'count' || runMode !== 'entretien';
  $('until-help').hidden = type === 'count';
  const helpKey = type === 'quota'
    ? untilWindowInput.value
    : (type === 'pace' ? `pace-${untilWindowInput.value}` : type);
  $('until-help').textContent = UNTIL_HELP[helpKey] || '';
}
renderUntil();
renderMode();

/* Une ligne repliée dit ce qu'elle contient d'actif. */
function updateAdvancedSummary() {
  const untilLabel = runMode === 'entretien' && untilTypeInput.value !== 'count' ? untilTypeInput.selectedOptions[0]?.textContent : '';
  $('dock-advanced-summary').textContent = [dryRunInput.checked && 'Simulation', untilLabel].filter(Boolean).join(', ');
}
dryRunInput.addEventListener('change', updateAdvancedSummary);
updateAdvancedSummary();

function untilChoice() {
  const type = untilTypeInput.value;
  if (type === 'time') {
    const at = new Date(untilAtInput.value);
    return { type, at: Number.isNaN(at.getTime()) ? null : at.toISOString() };
  }
  return (type === 'quota' || type === 'pace') ? { type, window: untilWindowInput.value } : { type };
}

function fmtClock(at) {
  return new Date(at).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

function savePrefs() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      mode: runMode,
      cureCorrections: cureInput.value,
      cureReprise: cureResumeInput.checked,
      order: projectOrder,
      excluded: [...excluded],
      pool,
      models: modelByPool,
      team,
      catalog: catalogInput.value,
      maxIssues: maxIssuesInput.value,
      runIssues: runIssuesInput.checked,
      bypassPipeline: bypassPipelineInput ? bypassPipelineInput.checked : true,
      runPrs: runPrsInput.checked,
      balancePasses: balancePassesInput ? balancePassesInput.checked : false,
      overrides: perProjectOverrides,
      review: reviewInput.checked,
      reviewProvider: reviewProviderChoice,
      reviewModel: reviewModelChoice,
      untilType: untilTypeInput.value,
      untilWindow: untilWindowInput.value,
      untilClock: untilAtInput.value.slice(11, 16) || undefined,
    }));
  } catch {
    // stockage indisponible : les préférences ne survivent pas au rechargement
  }
}

function showError(message) {
  formError.textContent = message || '';
  formError.hidden = !message;
  if (message) formError.scrollIntoView({ block: 'nearest' });
}

async function withButtonLoading(btn, loadingLabel, fn) {
  if (!btn) return fn();
  const prevText = btn.textContent;
  btn.disabled = true;
  if (loadingLabel) btn.textContent = loadingLabel;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    if (loadingLabel) btn.textContent = prevText;
  }
}

/** Jeton saisi dans Paramètres, demandé aussi par l'assistant de configuration quand AIM_ADMIN_TOKEN est défini. */
function adminTokenHeader() {
  const token = sessionStorage.getItem('aim.adminToken');
  return token ? { 'X-Admin-Token': token } : {};
}

async function postJson(url, body) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminTokenHeader() },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, data: { error: 'Serveur injoignable.' } };
  }
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function safeUrl(url) {
  try {
    const u = new URL(String(url ?? ''));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '#';
  } catch {
    return '#';
  }
}

function fmtDuration(ms) {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function fmtElapsed(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function baseTitle() {
  const names = projectsData.map((p) => p.name).filter(Boolean).join(', ');
  const title = 'Auto-Improve Master (AIM)';
  return names ? `${title} — ${names}` : title;
}

/* Signale, dans la liste des projets, ceux sur lesquels une IA travaille en ce moment. */
function markWorkingProjects() {
  const working = new Set(isRunning ? queue.filter((s) => s.status === 'running').map((s) => s.projectId) : []);
  for (const li of projectsEl.querySelectorAll('.project[data-id]')) {
    li.classList.toggle('is-working', working.has(li.dataset.id));
  }
}

function updateBanner() {
  btnCancelShutdown.hidden = !shutdownPending;
  const ended = queue.filter((s) => ['done', 'failed', 'skipped'].includes(s.status)).length;
  document.documentElement.style.setProperty('--cycle-done', String(queue.length ? ended / queue.length : 0));
  markWorkingProjects();

  if (isRunning && waiting) {
    statusBanner.className = 'status status-warn';
    statusHeadline.textContent = `En attente — reprise ${fmtClock(waiting.at)}`;
    statusSubline.textContent = `${waiting.reason}. Ne ferme pas la fenêtre.`;
    statusTimer.hidden = false;
    document.title = '⏸ En attente — AIM';
    return;
  }

  if (isRunning) {
    const actives = queue.filter((s) => s.status === 'running');
    const done = queue.filter((s) => s.status === 'done' || s.status === 'failed' || s.status === 'skipped').length;
    statusBanner.className = 'status status-running';
    if (actives.length > 1) {
      const summary = actives.map((a) => `${a.projectName} (${a.provider || 'moteur'})`).join(', ');
      statusHeadline.textContent = `${actives.length} tâches en parallèle : ${summary}`;
    } else if (actives.length === 1) {
      statusHeadline.textContent = `${actives[0].projectName} : ${actives[0].label.replace(/^Cure : /, '')}`;
    } else {
      statusHeadline.textContent = 'Exécution en cours…';
    }
    statusSubline.textContent = `${done} étape${done > 1 ? 's' : ''} sur ${queue.length} terminée${done > 1 ? 's' : ''}. Laisse cette fenêtre ouverte.`;
    statusTimer.hidden = false;
    if (runStartedAt) statusTimer.textContent = fmtElapsed(Date.now() - runStartedAt);
    document.title = `⏳ (${done + actives.length}/${queue.length}) AIM`;
    return;
  }

  if (queue.length === 0) {
    statusBanner.className = shutdownPending ? 'status status-warn' : 'status status-idle';
    statusHeadline.textContent = shutdownPending ? 'Extinction du PC programmée' : 'Prêt à lancer';
    statusSubline.textContent = shutdownNotice || 'Aucun cycle en cours';
    statusTimer.hidden = true;
    document.title = shutdownPending ? '⏻ Extinction programmée — AIM' : baseTitle();
    return;
  }

  const failed = queue.filter((s) => s.status === 'failed').length;
  const skipped = queue.filter((s) => s.outcome === 'annulé').length;
  const commits = queue.filter((s) => s.outcome === 'commit' || s.outcome === 'déployé').length;
  const totalMs = queue.reduce((acc, s) => acc + (s.durationMs || 0), 0);
  statusTimer.hidden = false;
  statusTimer.textContent = fmtElapsed(totalMs);
  const shutdownSuffix = `${stopReason ? ` · ${stopReason}` : ''}${shutdownNotice ? ` · ${shutdownNotice}` : ''}`;

  if (failed > 0) {
    statusBanner.className = 'status status-err';
    statusHeadline.textContent = `Terminé avec ${failed} échec(s)`;
    statusSubline.textContent = `${commits} succès · ${failed} échec(s) · ${queue.length} étape(s) au total.${shutdownSuffix}`;
    document.title = `❌ Terminé (${failed} échec) — AIM`;
  } else if (skipped > 0) {
    statusBanner.className = 'status status-warn';
    statusHeadline.textContent = "Cycle arrêté par l'utilisateur";
    statusSubline.textContent = `${commits} succès · ${skipped} étape(s) annulée(s).${shutdownSuffix}`;
    document.title = '⏹ Arrêté — AIM';
  } else {
    statusBanner.className = 'status status-done';
    statusHeadline.textContent = 'Cycle terminé avec succès';
    statusSubline.textContent = `${commits ? `${commits} étape${commits > 1 ? 's' : ''} sur ${queue.length} ${commits > 1 ? 'ont' : 'a'} donné un commit ou un déploiement` : 'Rien à modifier cette fois'}.${shutdownSuffix}`;
    document.title = '✅ Terminé — AIM';
  }
}

function setRunningUi(running) {
  isRunning = running;
  btnStop.hidden = !running;
  btnKill.hidden = !running;
  document.body.classList.toggle('is-running', running);
  $('work-title').textContent = running ? 'Tes projets' : 'Sur quels projets ?';
  $('engine-title').textContent = running ? 'Tes quotas' : 'Avec quelle IA ?';

  if (running && !timerInterval) {
    if (!runStartedAt) runStartedAt = Date.now();
    timerInterval = setInterval(() => {
      if (runStartedAt) statusTimer.textContent = fmtElapsed(Date.now() - runStartedAt);
    }, 1000);
  } else if (!running && timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  updateBanner();
  renderLaunch();
}

/* ---------- Réserves et modèles ---------- */

function isThirdParty(id) {
  return /^(claude|gpt)/i.test(id || '');
}

function modelsOfPool(key) {
  return availableModels.providers?.[key] || [];
}

const DEFAULT_MODEL_RESULTS_BADGE = '{note} %';
const DEFAULT_MODEL_RESULTS_LABEL = '{succes} acceptées · {echecs} refusées · {tauxErreur} % de refus';
let modelResults = new Map();
let modelResultsRequest = 0;
let modelResultsVisible = true;
let modelResultsMinSteps = 1;
let modelResultsRunLimit = 30;
let modelResultsBadge = DEFAULT_MODEL_RESULTS_BADGE;
let modelResultsLabel = DEFAULT_MODEL_RESULTS_LABEL;

function updateModelResults() {
  for (const chip of pickerEl.querySelectorAll('[data-model]')) {
    const result = modelResults.get(pool)?.get(chip.dataset.model);
    const label = chip.querySelector('.model-result');
    label.hidden = !modelResultsVisible || !result || result.total < modelResultsMinSteps;
    if (label.hidden) {
      label.textContent = '';
      delete chip.dataset.resultDetail;
      continue;
    }
    const fields = { note: result.score, tauxErreur: result.errorRate, total: result.total, succes: result.successes, echecs: result.failures };
    const format = (template) => template.replace(/\{(note|tauxErreur|total|succes|echecs)\}/g, (_, key) => fields[key]);
    label.textContent = format(modelResultsBadge);
    chip.dataset.resultDetail = format(modelResultsLabel);
  }
  if (tipTarget && pickerEl.contains(tipTarget)) showModelTip(tipTarget, { refresh: true });
}

async function loadModelResults() {
  const request = ++modelResultsRequest;
  try {
    const res = await fetch('/api/models/results');
    if (!res.ok) return;
    const { results } = await res.json();
    if (request !== modelResultsRequest) return;
    modelResults = new Map(POOLS.map(({ provider }) => [provider, new Map()]));
    for (const result of results) modelResults.get(result.provider)?.set(result.model, result);
    updateModelResults();
  } catch {
    // Conserve la dernière mesure disponible.
  }
}

function applyModelResultsConfig(values, { isPreview }) {
  modelResultsVisible = values['features.showModelResults'] !== false;
  modelResultsMinSteps = values['behavior.modelResultsMinSteps'] ?? 1;
  modelResultsBadge = values['content.modelResultsBadge'] === '{note}/100' ? '{note}/100' : DEFAULT_MODEL_RESULTS_BADGE;
  modelResultsLabel = values['content.modelResultsLabel'] ?? DEFAULT_MODEL_RESULTS_LABEL;
  updateModelResults();
  const limit = values['behavior.modelResultsRunLimit'] ?? 30;
  if (!isPreview && limit !== modelResultsRunLimit) {
    modelResultsRunLimit = limit;
    loadModelResults();
  }
}

const EFFORTS = ['Low', 'Medium', 'High', 'XHigh'];
const EFFORT_LABELS = { Low: 'Léger', Medium: 'Moyen', High: 'Élevé', XHigh: 'Maximal' };

function parseModel(m) {
  const clean = m.label.replace(/\s*\(défaut\)/i, '');
  const match = clean.match(/^(.*?)\s*\((Low|Medium|High|XHigh)\)$/i);
  const effort = match ? EFFORTS.find((e) => e.toLowerCase() === match[2].toLowerCase()) : null;
  const family = (match ? match[1] : clean).replace(/^(Gemini|Claude)\s+/i, '');
  return { id: m.id, family, effort, third: pool === 'agy' && isThirdParty(m.id) };
}

function currentModel() {
  const list = modelsOfPool(pool);
  if (list.some((m) => m.id === modelByPool[pool])) return modelByPool[pool];
  const def = availableModels.defaults?.[pool];
  return list.find((m) => m.id === def)?.id || list[0]?.id;
}

/* La répartition choisie, sans les modèles qui ne sont plus proposés. */
function teamMembers() {
  return team.filter((m) => allowedPools.some((p) => p.key === m.pool)).filter((m) => modelsOfPool(m.pool).length === 0 || modelsOfPool(m.pool).some((x) => x.id === m.model));
}

function memberName({ pool: key, model }) {
  const found = modelsOfPool(key).find((m) => m.id === model);
  return `${POOLS.find((p) => p.key === key).name}, ${found ? found.label.replace(/\s*\(défaut\)/i, '') : model}`;
}

function renderTeam() {
  const members = teamMembers();
  const model = currentModel();
  const chips = members.map((m) => `<button type="button" class="chip" data-team-remove="${esc(`${m.pool}|${m.model}`)}" title="Retirer de la répartition">${esc(memberName(m))} ×</button>`).join('');
  const add = !model || members.some((m) => m.pool === pool && m.model === model)
    ? ''
    : `<button type="button" class="chip chip-add" data-team-add>+ Ajouter ${esc(memberName({ pool, model }))}</button>`;
  const note = members.length === 1 ? '<span class="muted">Ajoutes-en un second pour répartir.</span>' : '';
  teamEl.innerHTML = `${chips}${add}${note}`;
  renderEngineSummary();
}

function renderEngineSummary() {
  const members = teamMembers().length;
  const pilotOn = document.querySelector('[data-pilot][aria-pressed="true"]')?.dataset.pilot;
  $('engine-more-summary').textContent = [
    reviewInput.checked && !reviewInput.disabled && 'Contre-expertise',
    members > 1 && `${members} modèles`,
    pilotOn === 'suggest' && 'Pilote : suggère',
    pilotOn === 'auto' && 'Pilote automatique',
  ].filter(Boolean).join(', ');
}

function renderReview() {
  const candidates = allowedPools.filter((p) => p.key !== pool);
  reviewInput.disabled = candidates.length === 0;
  reviewProviderInput.hidden = !reviewInput.checked || reviewInput.disabled;
  const requested = reviewProviderChoice ?? reviewDefaults.provider;
  const auto = candidates[0];
  reviewProviderInput.innerHTML = '<option value="">Automatique</option>' + candidates
    .map((p) => '<option value="' + esc(p.provider) + '">' + esc(p.name) + '</option>').join('');
  reviewProviderInput.value = candidates.some((p) => p.key === requested) ? requested : '';
  const reviewer = reviewProviderInput.value || auto?.key;
  const models = reviewer ? modelsOfPool(reviewer) : [];
  $('review-model-field').hidden = reviewProviderInput.hidden || models.length === 0;
  const wanted = reviewer === requested ? (reviewModelChoice ?? reviewDefaults.model) : '';
  reviewModelInput.innerHTML = models.map((m) => '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>').join('');
  reviewModelInput.value = models.some((m) => m.id === wanted) ? wanted
    : (models.find((m) => m.id === availableModels.defaults?.[reviewer])?.id || models[0]?.id || '');
  reviewModelInput.dataset.provider = reviewer || '';
  renderEngineSummary();
}

for (const input of [reviewInput, reviewProviderInput, reviewModelInput]) {
  input.addEventListener('change', () => {
    if (input === reviewProviderInput) {
      reviewProviderChoice = input.value;
      reviewModelChoice = '';
    } else if (input === reviewModelInput) {
      reviewProviderChoice = input.dataset.provider;
      reviewModelChoice = input.value;
    }
    renderReview();
    renderLaunch();
    savePrefs();
  });
}

function engineChoice() {
  const members = teamMembers();
  const engines = members.length > 1
    ? members.map((m) => ({ provider: POOLS.find((p) => p.key === m.pool).provider, model: m.model }))
    : null;
  return {
    provider: engines?.[0].provider ?? POOLS.find((p) => p.key === pool).provider,
    model: engines?.[0].model ?? currentModel(),
    ...(engines && { engines }),
    review: reviewInput.checked && !reviewInput.disabled,
    reviewProvider: reviewProviderInput.value,
    reviewModel: reviewModelInput.value,
    bypassPipeline: bypassPipelineInput ? bypassPipelineInput.checked : true,
  };
}

function poolWindows(key) {
  const data = { claude: claudeUsageData, agy: agyUsageData, codex: codexUsageData, grok: grokUsageData }[key];
  if (!data) return { error: 'Lecture du quota…' };
  if (data.unsupported) return { error: data.error };
  if (!data.available) return { error: `Quota indisponible : ${data.error || 'erreur inconnue'}` };
  return key === 'agy' && isThirdParty(modelByPool.agy)
    ? { short: data.thirdPartyFiveHour, long: data.thirdPartySevenDay }
    : { short: data.fiveHour, long: data.sevenDay };
}

/* Tokens restants, temps restant avant remise à zéro, et lecture de l'écart entre les deux. */
let quotaMetric = 'ratio';
let quotaMainWindow = 'week';
let paceMargin = 10;

function applyQuotaConfig(values) {
  const next = [
    values['appearance.quotaMetric'] === 'gap' ? 'gap' : 'ratio',
    values['appearance.quotaMainWindow'] === 'short' ? 'short' : 'week',
    values['behavior.quotaPaceMargin'] ?? 10,
    values['appearance.quotaCards'] === 'all',
  ];
  if (next.join() === [quotaMetric, quotaMainWindow, paceMargin, allQuotaDetails].join()) return;
  [quotaMetric, quotaMainWindow, paceMargin, allQuotaDetails] = next;
  renderPools();
  renderLaunch();
}

function windowStats(win) {
  if (!win || typeof win.usedPercent !== 'number') return null;
  const tokens = Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
  let remMs = null;
  let time = null;
  const resetsMs = win.resetsAt ? Date.parse(win.resetsAt) : NaN;
  if (!Number.isNaN(resetsMs) && win.periodMs > 0) {
    remMs = Math.max(0, resetsMs - Date.now());
    time = Math.max(0, Math.min(100, Math.round((remMs / win.periodMs) * 100)));
  }
  let tone = 'ok';
  let pace = 'even';
  let verdict = time === null ? 'Fenêtre non entamée' : 'Dans le rythme';
  if (tokens <= 10) {
    tone = 'bad';
    verdict = 'Presque épuisé';
  } else if (time !== null && tokens < time - paceMargin) {
    tone = 'warn';
    verdict = 'Tu consommes trop vite';
  } else if (time !== null && tokens >= time + paceMargin) {
    verdict = 'Tu as de la marge';
  }
  const gap = tokens - (time ?? 100);
  if (time !== null && gap >= paceMargin) pace = 'ahead';
  else if (time !== null && gap < -paceMargin) pace = 'behind';
  // Échéance passée : le quota affiché est périmé, aucun rapport à en tirer.
  const ratio = remMs === 0 ? null : paceRatio(Math.max(0, Math.min(100, 100 - win.usedPercent)), remMs, win.periodMs);
  return { tokens, time, remMs, tone, verdict, pace, gap, ratio, resetsAt: win.resetsAt };
}

const fmtRatio = (ratio) => '×' + ratio.toLocaleString('fr-FR', ratio < 9.95
  ? { minimumFractionDigits: 1, maximumFractionDigits: 1 }
  : { maximumFractionDigits: 0 });

/* Dernier dessin de chaque jauge : l'écart ne se déploie que si ses valeurs changent, pas à chaque rendu. */
const PACE_REVEAL_MS = 900;
const paceDrawn = new Map();

function paceReveal(id, values) {
  const last = paceDrawn.get(id);
  const at = last?.values === values ? last.at : Date.now();
  paceDrawn.set(id, { values, at });
  const age = Date.now() - at;
  // Un rendu pendant l'animation la reprend où elle en était.
  return age < PACE_REVEAL_MS ? { cls: ' is-fresh', style: `;--age:-${age}ms` } : { cls: '', style: '' };
}

/* Tokens et temps restants sur une même règle : l'espace entre les deux repères est l'avance ou le retard. */
function renderWindow(poolKey, kind, win, { brief = false } = {}) {
  const week = kind === 'week';
  const main = kind === quotaMainWindow;
  const title = week ? 'Sur 7 jours' : 'Sur 5 heures';
  const size = main ? ' is-main' : '';
  const s = windowStats(win);
  if (!s) return `<span class="win${size}"><span class="win-title">${title}</span><span class="reset">Pas de donnée</span></span>`;
  const clock = fmtResetClock(s.resetsAt, s.remMs);
  const reset = s.remMs === null ? 'Aucune remise à zéro prévue' : `Remis à zéro dans ${fmtRemainingTime(s.remMs)} (${esc(clock)})`;
  const time = s.time ?? 100;
  const points = Math.abs(s.gap);
  const unit = `point${points > 1 ? 's' : ''}`;
  const ratio = s.ratio === null ? '–' : fmtRatio(s.ratio);
  const gapText = s.gap === 0 ? 'Aucun écart' : `${points} ${unit} ${s.gap > 0 ? 'd’avance' : 'de retard'}`;
  const hero = quotaMetric === 'gap' ? `${s.gap > 0 ? '+' : s.gap < 0 ? '−' : ''}${points}<small> ${unit}</small>` : ratio;
  const reveal = paceReveal(`${poolKey}|${kind}`, `${s.tokens}|${time}`);
  const help = `${s.tokens} % de tokens restants pour ${time} % de temps restant : ${gapText.toLowerCase()}, rapport ${ratio}. Une graduation vaut ${week ? 'un jour' : 'une heure'}. ${reset}`;
  if (brief) {
    return `<span class="win is-brief tone-${s.tone} pace-${s.pace}" style="--t:${s.tokens};--r:${time};--units:${week ? 7 : 5}" title="${title} : ${help}">
      <span class="win-brief"><b>${s.tokens} %</b> de tokens <span class="verdict">${s.verdict}</span></span>
      <span class="pace"><span class="pace-track" aria-hidden="true"><span class="pace-fill"><i class="pace-base"></i><i class="pace-gap"></i></span><i class="pace-pin pace-pin-time"></i><i class="pace-pin pace-pin-tokens"></i></span></span>
    </span>`;
  }
  return `<span class="win${size} tone-${s.tone} pace-${s.pace}${reveal.cls}" style="--t:${s.tokens};--r:${time};--units:${week ? 7 : 5}${reveal.style}" title="${help}">
    <span class="win-top"><span class="win-title">${title}</span><span class="reset">${reset}</span></span>
    <span class="win-head">
      <b class="pace-hero">${hero}</b>
      <span class="pace-read"><span class="verdict">${s.verdict}</span><span class="pace-second">${s.tokens} % des tokens, ${time} % du temps</span></span>
    </span>
    <span class="pace">
      <span class="pace-track" aria-hidden="true"><span class="pace-fill"><i class="pace-base"></i><i class="pace-gap"></i></span><i class="pace-pin pace-pin-time"></i><i class="pace-pin pace-pin-tokens"></i></span>
    </span>
  </span>`;
}

/* L'IA dont le quota mérite le plus d'être utilisé maintenant, avec la raison. */
function engineAdvice() {
  const best = recommendEngine(allowedPools.map((p) => {
    const w = poolWindows(p.key);
    return { key: p.key, windows: [w.short, w.long] };
  }));
  if (!best) return null;
  const reset = best.remMs === null ? 'fenêtre non entamée' : `remis à zéro dans ${fmtRemainingTime(best.remMs)}`;
  return { key: best.key, why: `${best.tokens} % de tokens restants sur 7 jours, ${reset}. C’est le quota à utiliser en premier.` };
}

function renderPools() {
  const advice = engineAdvice();
  const active = document.activeElement;
  const focused = active?.dataset?.pool;
  const focusedNative = active?.dataset?.native;
  poolsEl.innerHTML = allowedPools.map((p) => {
    const w = poolWindows(p.key);
    const on = p.key === pool;
    const quotaId = p.key === 'agy' && isThirdParty(modelByPool.agy) ? 'agy-claude' : p.key;
    const full = on || allQuotaDetails;
    const scope = full && p.key === 'agy'
      ? `<span class="pool-scope">Quota des modèles ${isThirdParty(modelByPool.agy) ? 'Claude' : 'Gemini'}</span>`
      : '';
    const kinds = quotaMainWindow === 'week' ? ['week', 'short'] : ['short', 'week'];
    const winOf = (kind) => (kind === 'week' ? w.long : w.short);
    const body = w.error
      ? `<span class="reset">${esc(w.error)}</span>`
      : full
        ? `<span class="windows">${kinds.map((kind) => renderWindow(quotaId, kind, winOf(kind))).join('')}</span>`
        : renderWindow(quotaId, kinds[0], winOf(kinds[0]), { brief: true });
    const badge = advice?.key === p.key ? `<span class="pool-badge" title="${esc(advice.why)}">Conseillée</span>` : '';
    return `<div class="pool${full ? ' is-full' : ''}" role="radio" aria-checked="${on}" tabindex="0" data-pool="${p.key}">
      <span class="pool-name">
        <span class="pool-title"><i class="pool-radio" aria-hidden="true"></i><strong>${esc(p.name)}</strong>${badge}</span>
        <button type="button" class="pool-terminal-btn" data-native="${p.provider}" aria-haspopup="dialog" aria-label="Ouvrir un terminal ${esc(p.name)}" title="Ouvrir un terminal ${esc(p.name)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 4 4 4-4 4M8.5 12H13"/></svg></button>
      </span>
      ${scope}${body}
    </div>`;
  }).join('');
  if (focused) poolsEl.querySelector(`[data-pool="${focused}"]`)?.focus();
  else if (focusedNative) poolsEl.querySelector(`[data-native="${focusedNative}"]`)?.focus();
}

function renderPicker() {
  renderReview();
  const models = allowedPools.length ? modelsOfPool(pool).map(parseModel) : [];
  if (models.length === 0) {
    pickerEl.innerHTML = '<p class="muted">Aucun modèle disponible pour cette réserve.</p>';
    renderLaunch();
    return;
  }
  const selected = models.find((m) => m.id === currentModel()) || models[0];
  const families = [...new Set(models.map((m) => m.family))];
  const efforts = models
    .filter((m) => m.family === selected.family && m.effort)
    .sort((a, b) => EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort));
  const chip = (id, label, on, info = false) => `<button type="button" class="chip" data-model="${esc(id)}" aria-pressed="${on}"${info ? ' data-info' : ''}><span>${esc(label)}</span><small class="model-result" hidden></small></button>`;
  const familyTarget = (family) => {
    const list = models.filter((m) => m.family === family);
    return (list.find((m) => m.effort === selected.effort) || list.find((m) => m.effort === 'Medium') || list[0]).id;
  };

  const familyRow = (label, third) => {
    const own = families.filter((f) => models.some((m) => m.family === f && m.third === third));
    const seen = allModelsOpen || !modelsShown || own.length <= modelsShown + 1 ? own : own.filter((f, i) => i < modelsShown || f === selected.family);
    const rest = own.length - seen.length;
    const more = rest > 0 || (allModelsOpen && modelsShown && own.length > modelsShown + 1)
      ? `<button type="button" class="chip chip-more" data-all-models aria-expanded="${allModelsOpen}">${rest > 0 ? `${rest} autres` : 'Réduire'}</button>` : '';
    const chips = seen
      .map((f) => chip(familyTarget(f), f, f === selected.family, true))
      .join('') + more;
    return chips ? `<div class="picker-row"><span>${label}</span><div class="chips">${chips}</div></div>` : '';
  };
  const effortRow = efforts.length > 1
    ? `<div class="picker-row"><span>Effort</span><div class="chips">${efforts.map((m) => chip(m.id, EFFORT_LABELS[m.effort], m.id === selected.id)).join('')}</div></div>`
    : '';
  const hasThird = models.some((m) => m.third);
  pickerEl.innerHTML = `${familyRow(hasThird ? 'Gemini' : 'Modèle', false)}${familyRow('Claude', true)}${effortRow}`;
  renderTeam();
  updateModelResults();
  hideModelTip();
  renderLaunch();
}

/* ---------- Bulle d'information des modèles ---------- */

const tipEl = $('model-tip');
let tipTarget = null;

function hideModelTip() {
  tipTarget?.removeAttribute('aria-describedby');
  tipTarget = null;
  tipEl.hidden = true;
}

function modelBaseKey(id) {
  return String(id || '')
    .trim()
    .toLowerCase()
    .replace(/:[a-z0-9._-]+$/i, '')
    .replace(/-(low|medium|high|xhigh|max|ultra|persistent)$/i, '');
}

function modelDescription(id) {
  const map = availableModels.descriptions;
  if (!map || typeof map !== 'object') return null;
  const key = modelBaseKey(id);
  return Object.hasOwn(map, key) ? map[key] : null;
}

function formatSpecRows(specs) {
  if (!specs || typeof specs !== 'object') return [];
  const rows = [];
  if (specs.context) rows.push(['Contexte', specs.context]);
  if (specs.modalities) rows.push(['Modalités', specs.modalities]);
  if (specs.price) rows.push(['Tarif', specs.price]);
  return rows;
}

function showModelTip(chip, { refresh = false } = {}) {
  if (chip === tipTarget && !refresh) return;
  hideModelTip();
  const detail = chip.dataset.resultDetail;
  if (!chip.hasAttribute('data-info') && !detail) return;
  const id = chip.dataset.model;
  const hasModelInfo = chip.hasAttribute('data-info');
  const live = hasModelInfo ? modelDescription(id) : null;
  const local = hasModelInfo ? modelInfo(id) : null;
  const specsRows = formatSpecRows(live?.specs);
  let body = '';
  let source = '';

  if (live?.card) {
    const cardRows = MODEL_INFO_LABELS.map(([key, label]) => [label, live.card[key]]).filter(([, v]) => v);
    body = `<dl>${[...cardRows, ...specsRows].map(([label, val]) => `<dt>${esc(label)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>`;
    source = live.sourceLabel || '';
  } else if (local) {
    const localRows = MODEL_INFO_LABELS.map(([key, label]) => [label, local[key]]).filter(([, v]) => v);
    body = `<dl>${[...localRows, ...specsRows].map(([label, val]) => `<dt>${esc(label)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>`;
    source = live?.sourceLabel ? `Fiche locale · ${live.sourceLabel}` : 'Fiche locale';
  } else if (live?.rawDescription) {
    const autoRows = [];
    if (live.specs?.size) autoRows.push(['Taille', live.specs.size]);
    if (typeof live.specs?.reasoning === 'boolean') autoRows.push(['Réflexion', live.specs.reasoning ? 'Oui' : 'Non']);
    body = `<p class="model-tip-desc">${esc(live.rawDescription)}</p>`
      + (autoRows.length + specsRows.length > 0
        ? `<dl>${[...autoRows, ...specsRows].map(([label, val]) => `<dt>${esc(label)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>`
        : '');
    source = live.sourceLabel || '';
  } else if (hasModelInfo) {
    body = '<p>Pas encore de fiche pour ce modèle.</p>';
  }

  const footer = source ? `<p class="model-tip-source">${esc(source)}</p>` : '';
  const score = detail ? `<small class="model-result">${esc(chip.querySelector('.model-result').textContent)}</small>` : '';
  const results = detail ? `<p class="model-tip-desc">${esc(detail)}</p>` : '';
  tipEl.innerHTML = `<strong>${esc(chip.firstElementChild.textContent)}${score}</strong>${results}${body}${footer}`;
  tipEl.hidden = false;
  tipTarget = chip;
  chip.setAttribute('aria-describedby', tipEl.id);

  // Sous le bouton, ou au-dessus s'il n'y a pas la place, sans sortir de la fenêtre.
  const box = chip.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = tipEl;
  const below = box.bottom + 8;
  const top = below + height <= window.innerHeight - 8 ? below : box.top - height - 8;
  tipEl.style.top = `${Math.max(8, top)}px`;
  tipEl.style.left = `${Math.max(8, Math.min(box.left, document.documentElement.clientWidth - width - 8))}px`;
}

for (const [type, show] of [['mouseover', true], ['focusin', true], ['mouseout', false], ['focusout', false]]) {
  pickerEl.addEventListener(type, (e) => {
    const chip = e.target.closest('[data-model]');
    if (!chip || chip.contains(e.relatedTarget)) return;
    if (show) showModelTip(chip);
    else hideModelTip();
  });
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideModelTip(); });
window.addEventListener('scroll', hideModelTip, true);

poolsEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-native]')) return;
  const card = e.target.closest('[data-pool]');
  if (!card) return;
  pool = card.dataset.pool;
  savePrefs();
  renderPools();
  renderPicker();
});

poolsEl.addEventListener('keydown', (e) => {
  if (e.target.closest('[data-native]')) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const card = e.target.closest('[data-pool]');
  if (!card) return;
  e.preventDefault();
  card.click();
});

teamEl.addEventListener('click', (e) => {
  const add = e.target.closest('[data-team-add]');
  const remove = e.target.closest('[data-team-remove]');
  if (!add && !remove) return;
  team = add
    ? [...teamMembers(), { pool, model: currentModel() }]
    : teamMembers().filter((m) => `${m.pool}|${m.model}` !== remove.dataset.teamRemove);
  savePrefs();
  renderPicker();
});

pickerEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-all-models]')) {
    allModelsOpen = !allModelsOpen;
    renderPicker();
    pickerEl.querySelector('[data-all-models]')?.focus();
    return;
  }
  const chip = e.target.closest('[data-model]');
  if (!chip) return;
  modelByPool[pool] = chip.dataset.model;
  savePrefs();
  renderPools();
  renderPicker();
  pickerEl.querySelector(`[data-model="${CSS.escape(chip.dataset.model)}"]`)?.focus();
});

/* ---------- Projets ---------- */

function syncProjectOrder() {
  const knownIds = projectsData.map((p) => p.id);
  projectOrder = projectOrder.filter((id) => knownIds.includes(id));
  for (const id of knownIds) {
    if (!projectOrder.includes(id)) projectOrder.push(id);
  }
}

function selectedProjectIds() {
  return projectOrder.filter((id) => !excluded.has(id) && projectsData.find((p) => p.id === id)?.exists);
}

function isAutoIssue(issue) {
  return issue.labels?.some((l) => l.name === 'source:auto-improve');
}

/* Une issue déjà tentée n'est plus reprise toute seule : on dit pourquoi, et quoi faire. */
function renderTried(issue, off) {
  const r = issue.retrying;
  if (r) {
    const text = `Échec ${r.failures}/${r.max} : sera reprise avec plus de moyens au prochain cycle. ${r.detail}`;
    return `<small class="tried flag-warn" title="${esc(text)}">${esc(text)}</small>`;
  }
  const t = issue.tried;
  if (!t) return '';
  const date = new Date(t.date).toLocaleDateString('fr-FR');
  const text = t.outcome === 'commit'
    ? `Corrigée le ${date}, à pousser`
    : `Échecs répétés, dernier le ${date} (${t.outcome}) : plus reprise automatiquement. ${t.detail || ''}`;
  const retry = t.patchId
    ? ` <button type="button" class="btn btn-sm" data-act="retry" data-patch="${esc(t.patchId)}" ${off}>Réessayer avec le correctif refusé</button>`
    : '';
  return `<small class="tried ${t.outcome === 'commit' ? '' : 'flag-warn'}" title="${esc(text)}">${esc(text)}</small>${retry}`;
}

/* État laissé par le pipeline des issues (labels ai:*) : question en attente, sans suite, découpée. */
const ISSUE_STATES = {
  'ai:needs-info': ['Question en attente de ta réponse', 'flag-warn'],
  'ai:no-fix': ['Analysée : sans suite', ''],
  'ai:split': ['Découpée en sous-issues', ''],
};

function issueStateLabel(issue) {
  const name = (issue.labels || []).map((l) => l.name).find((n) => ISSUE_STATES[n]);
  return name ? ISSUE_STATES[name] : null;
}

function issueStateBadge(issue) {
  const state = issueStateLabel(issue);
  return state ? ` <small class="tried ${state[1]}">${esc(state[0])}</small>` : '';
}

function renderOpenItems(p) {
  if (p.openIssues.length + p.openPrs.length === 0) return '';
  const off = isRunning || !allowedPools.length ? 'disabled' : '';
  const issues = p.openIssues.map((i) => {
    const number = esc(i.number);
    const action = window.__allowDirectIssueFix !== false
      ? `<button type="button" class="btn btn-sm btn-primary" data-act="fix" data-issue="${number}" ${off}>Corriger</button>`
      : '';
    const dossier = isAutoIssue(i) || issueStateLabel(i) ? `<button type="button" class="btn btn-sm" data-act="issue" data-issue="${number}">${issueStateLabel(i) ? 'Répondre' : 'Dossier'}</button> ` : '';
    return `<li class="open-item"><b>#${number}</b><span><a href="${esc(safeUrl(i.url))}" target="_blank" rel="noreferrer" title="${esc(i.title)}">${esc(i.title)}</a>${issueStateBadge(i)}${renderTried(i, off)}</span><span class="open-actions">${dossier}${action}</span></li>`;
  }).join('');
  const prs = p.openPrs.map((pr) => {
    const num = esc(pr.number);
    const merge = pr.isDraft ? '<span class="muted">Brouillon</span>' : `<button type="button" class="btn btn-sm" data-act="merge-pr" data-pr="${num}" ${off}>Fusionner</button>`;
    const fix = `<button type="button" class="btn btn-sm btn-primary" data-act="fix-pr" data-pr="${num}" title="Un moteur IA résout les conflits, corrige les défauts et pousse sur la branche de la PR" ${off}>Corriger</button>`;
    return `<li class="open-item"><b>PR ${num}</b><span><a href="${esc(safeUrl(pr.url))}" target="_blank" rel="noreferrer" title="${esc(pr.headRefName)} → ${esc(pr.baseRefName)}">${esc(pr.title)}</a></span><span class="open-actions">${fix}${merge}</span></li>`;
  }).join('');
  const fixAll = window.__allowDirectIssueFix !== false && p.openIssues.length > 1
    ? `<button type="button" class="btn btn-sm btn-primary" data-act="fix-all" ${off}>Corriger les issues</button>`
    : '';
  const audit = p.openPrs.length
    ? `<button type="button" class="btn btn-sm btn-primary" data-act="audit" ${off}>Analyser ${p.openPrs.length > 1 ? `les ${p.openPrs.length} PR` : 'la PR'}</button>`
    : '';
  const bulk = fixAll + audit;
  return `<ul class="open-items" id="open-${esc(p.id)}">${issues}${prs}${bulk ? `<li class="open-bulk">${bulk}</li>` : ''}</ul>`;
}

function renderDeployButton(p, { menuItem = false } = {}) {
  const onMain = p.branch === p.workBranch;
  const label = window.__deployButtonLabel || 'Déployer en prod';
  const defaultTitle = p.deployType === 'github-workflow'
    ? `Lance le workflow ${p.workflow || 'deploy.yml'} sur GitHub Actions (${p.workBranch})`
    : `Publie une nouvelle version et met à jour YunoHost`;
  const deployment = p.deployment;
  const sha = deployment?.lastDeploy?.sha || deployment?.published?.sha;
  const reason = deployment?.message ? `${deployment.message}${sha ? ` (${sha.slice(0, 7)})` : ''}` : defaultTitle;
  const title = !onMain ? `Impossible hors de la branche ${p.workBranch}` : (p.dirty ? 'Commite tes modifications avant de déployer' : reason);
  const cls = menuItem ? 'row-menu-item' : 'btn btn-sm';
  const roleAttr = menuItem ? ' role="menuitem"' : '';
  return `<button type="button" class="${cls}"${roleAttr} data-act="deploy" title="${esc(title)}" ${isRunning || p.dirty || !onMain || !deployment?.eligible ? 'disabled' : ''}>${esc(label)}</button>`;
}

function passesBadgeLabel(total) {
  const raw = String(window.__passesBadgeLabel || 'passes').trim() || 'passes';
  if (total <= 1 && /s$/i.test(raw) && raw.length > 1) return raw.slice(0, -1);
  return raw;
}

function fmtShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** D'où vient le total : entretien, Cure et issues (seulement ce qui existe). */
function passKinds(stats) {
  return [[stats.catalogPasses, 'entretien'], [stats.curePasses, 'Cure'], [stats.issuePasses, 'issues']]
    .filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(' · ');
}

function buildPassStatsTooltip(stats) {
  if (!stats) return '';
  const parts = [`${stats.totalPasses} ${passesBadgeLabel(stats.totalPasses)}`];
  const kinds = passKinds(stats);
  if (kinds) parts.push(`: ${kinds}`);
  const breakdown = [];
  if (stats.commits) breakdown.push(`${stats.commits} commit${stats.commits > 1 ? 's' : ''}`);
  if (stats.successRate !== null) breakdown.push(`${stats.successRate} % réussite`);
  if (stats.noChange) breakdown.push(`${stats.noChange} sans changement`);
  if (stats.failed) breakdown.push(`${stats.failed} échec${stats.failed > 1 ? 's' : ''}`);
  if (stats.interrupted) breakdown.push(`${stats.interrupted} coupure${stats.interrupted > 1 ? 's' : ''}`);
  if (stats.quotaHits) breakdown.push(`${stats.quotaHits} quota${stats.quotaHits > 1 ? 's' : ''}`);
  if (breakdown.length) parts.push(`(${breakdown.join(' · ')})`);
  if (stats.recentPasses > 0) {
    parts.push(`· ${stats.recentPasses} sur ${stats.recentDays} j`);
  }
  if (stats.tokens > 0) {
    parts.push(`· ${fmtTokens(stats.tokens)} tokens`);
  }
  return parts.join(' ');
}

function renderPassStatsPanel(stats) {
  if (!stats) return '';
  const total = stats.totalPasses || 0;
  const recentLabel = `${stats.recentDays || 7} j`;
  const lastDate = fmtShortDate(stats.lastPassAt);
  const firstDate = fmtShortDate(stats.firstPassAt);
  const kpis = [
    { label: 'Total', value: String(total), sub: passKinds(stats) },
    { label: 'Réussite', value: stats.successRate !== null ? `${stats.successRate} %` : '—', sub: `${stats.commits || 0} commit${stats.commits > 1 ? 's' : ''}` },
    { label: `Récents (${recentLabel})`, value: String(stats.recentPasses || 0), sub: `${stats.recentCommits || 0} commit${stats.recentCommits > 1 ? 's' : ''}` },
    { label: 'Échecs / Sans ch.', value: `${stats.failed || 0} / ${stats.noChange || 0}`, sub: `${stats.interrupted || 0} coup. · ${stats.quotaHits || 0} quota` },
  ];
  if (stats.tokens > 0) {
    kpis.push({
      label: 'Tokens',
      value: fmtTokens(stats.tokens),
      sub: stats.avgTokensPerPass ? `~${fmtTokens(stats.avgTokensPerPass)} / passe` : '',
    });
  }
  const foot = [
    lastDate ? `Dernière passe : ${lastDate}` : '',
    firstDate && firstDate !== lastDate ? `Depuis le ${firstDate}` : '',
    !stats.persisted && total > 0 ? 'Calculé depuis l’historique actuel (sera figé au prochain cycle)' : '',
  ].filter(Boolean).join(' · ');

  return `<div class="pass-stats">
    <div class="pass-stats-head">
      <div class="pass-stats-title">
        <strong>Statistiques des passes</strong>
        ${foot ? `<span class="muted">${esc(foot)}</span>` : ''}
      </div>
      <button type="button" class="btn btn-sm evo-open-btn" data-act="evolution">Voir l’évolution</button>
    </div>
    <div class="pass-stats-grid">
      ${kpis.map((k) => `<div class="pass-kpi"><span class="pass-kpi-label">${esc(k.label)}</span><b>${esc(k.value)}</b>${k.sub ? `<small>${esc(k.sub)}</small>` : ''}</div>`).join('')}
    </div>
  </div>`;
}

function renderDetails(p) {
  const ov = perProjectOverrides[p.id] || {};
  const next = p.nextTask ? `${p.nextTask.title} (${p.nextTask.area})` : 'aucune';
  const deploySha = p.deployment?.lastDeploy?.sha || p.deployment?.published?.sha;
  return `<div class="details">
    <p><span class="muted">Prochain sous-agent :</span> ${esc(next)}</p>
    ${p.deployment ? `<p class="muted">${esc(p.deployment.message)}${deploySha ? ` · <code>${esc(deploySha)}</code>` : ''}</p>` : ''}
    ${p.passStats ? renderPassStatsPanel(p.passStats) : ''}
    <div class="override">
      <span class="muted">Réglage propre à ce projet</span>
      <label>Passes <input type="number" min="0" max="20" data-ov="catalogIterations" value="${ov.catalogIterations ?? ''}" placeholder="${esc(catalogInput.value)}"></label>
      <label><input type="checkbox" data-ov="runIssues" ${(ov.runIssues ?? runIssuesInput.checked) ? 'checked' : ''}> Issues</label>
      <label><input type="checkbox" data-ov="runPrs" ${(ov.runPrs ?? runPrsInput.checked) ? 'checked' : ''}> PR</label>
      ${perProjectOverrides[p.id] ? '<button type="button" class="btn btn-sm" data-act="ov-reset">Revenir au réglage commun</button>' : ''}
    </div>
    <ul>${p.recentCommits.slice(0, 3).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
  </div>`;
}

function renderProject(p, idx) {
  const on = !excluded.has(p.id) && p.exists;
  const check = `<input type="checkbox" data-include ${on ? 'checked' : ''} ${p.exists ? '' : 'disabled'} aria-label="Inclure ${esc(p.name)} dans le cycle">`;
  if (!p.exists) {
    return `<li class="project is-off" data-id="${esc(p.id)}" style="--accent-project:${esc(p.color)}">
      <div class="project-row">${check}<div class="project-name"><strong>${esc(p.name)}</strong><span class="flags flag-bad">${esc(p.error || `Dossier introuvable : ${p.path}`)}</span></div></div></li>`;
  }

  const onMain = p.branch === p.workBranch;
  const canAct = !isRunning && onMain;
  /* Un état qui appelle une action porte le bouton qui le règle. */
  const flag = (tone, label, act = '', title = '') => (act
    ? `<button type="button" class="flag-act flag-${tone}" data-act="${act}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`
    : `<span class="flag-${tone}"${title ? ` title="${esc(title)}"` : ''}>${label}</span>`);
  const questions = p.openIssues.filter((i) => i.labels?.some((l) => l.name === 'ai:needs-info')).length;
  const flags = [
    onMain ? '' : `<span class="flag-bad" title="Passe sur ${esc(p.workBranch)} avant de pousser ou déployer (branche de travail réglable dans Configuration)">Branche ${esc(p.branch)}</span>`,
    p.dirty ? flag('warn', 'Modifications à commiter', canAct ? 'commit' : '', 'Enregistrer ces modifications dans Git') : '',
    p.ahead > 0 ? flag('warn', `${p.ahead} commit${p.ahead > 1 ? 's' : ''} à pousser`, canAct ? 'push' : '', 'Envoyer ces commits sur GitHub') : '',
    questions ? flag('warn', `${questions} question${questions > 1 ? 's' : ''} pour toi`, 'open-items', 'L’IA attend ta réponse pour continuer') : '',
    p.hasLock ? flag('bad', 'Déverrouiller', 'unlock', 'Un cycle précédent a laissé le fichier .auto-improve/run.lock : le projet est verrouillé') : '',
    p.patches?.length ? flag('muted', `${p.patches.length} correctif${p.patches.length > 1 ? 's' : ''} refusé${p.patches.length > 1 ? 's' : ''}`, 'patches', 'Relire ce qui a été annulé, ou réessayer') : '',
    p.ghError ? flag('muted', 'GitHub injoignable', '', p.ghError) : '',
  ].join('');
  const listOpen = openLists.get(p.id) ?? openItemsByDefault;
  /* Rien d'ouvert, rien à afficher : seuls les nombres utiles restent. */
  const count = (n, label) => (n && !p.remotePending && !p.ghError
    ? `<button type="button" class="count has" data-act="open-items" aria-expanded="${listOpen}" aria-controls="open-${esc(p.id)}" title="${listOpen ? 'Masquer' : 'Voir'} la liste des issues et des PR"><b>${n}</b> ${label}</button>`
    : '');
  const loading = p.remotePending ? '<span class="count" title="Lecture de GitHub en arrière-plan">GitHub…</span>' : '';
  const off = isRunning || !onMain ? 'disabled' : '';
  const menuLabel = window.__projectActionsMenuLabel || 'Actions';
  const openFolderLabel = window.__openFolderButtonLabel || 'Ouvrir le dossier';
  const isExpanded = expanded.has(p.id);
  const hasDeployAction = Boolean(p.deployType && p.deployType !== 'none');
  const gitActions = [
    p.hasLock ? '<button type="button" class="row-menu-item is-danger" role="menuitem" data-act="unlock">Déverrouiller</button>' : '',
    p.dirty ? `<button type="button" class="row-menu-item" role="menuitem" data-act="commit" ${off}>Commiter</button>` : '',
    p.ahead > 0 ? `<button type="button" class="row-menu-item" role="menuitem" data-act="push" ${off}>Pousser (${p.ahead})</button>` : '',
    p.patches?.length ? `<button type="button" class="row-menu-item" role="menuitem" data-act="patches">Correctifs refusés (${p.patches.length})</button>` : '',
    hasDeployAction ? renderDeployButton(p, { menuItem: true }) : '',
  ].filter(Boolean).join('');
  const actions = `<details class="row-menu" data-project-menu="${esc(p.id)}">
    <summary class="btn btn-sm row-menu-trigger" aria-haspopup="menu" title="Options et actions pour ${esc(p.name)}">
      <span class="row-menu-label">${esc(menuLabel)}</span>
    </summary>
    <div class="row-menu-panel" role="menu" aria-label="Actions pour ${esc(p.name)}">
      <div class="row-menu-group" role="group" aria-label="Projet">
        <button type="button" class="row-menu-item" role="menuitem" data-act="open-folder" title="Ouvrir ${esc(p.path)} dans l’explorateur de fichiers">${esc(openFolderLabel)}</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="idea">Idée</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="tasks">Sous-agents (${p.tasksCount})</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="cure" title="Défauts trouvés et corrigés par la dernière Cure">Bilan de la Cure</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="map" title="Voir la carte du travail effectué">${esc(window.__mapButtonLabel || 'Voir la carte')}</button>
        <button type="button" class="row-menu-item more" role="menuitem" data-act="more" aria-expanded="${isExpanded}">${isExpanded ? 'Masquer les détails' : 'Détails'}</button>
      </div>
      ${gitActions ? `<div class="row-menu-group" role="group" aria-label="Git et déploiement">${gitActions}</div>` : ''}
      <div class="row-menu-group" role="group" aria-label="File et cycle">
        <button type="button" class="row-menu-item" role="menuitem" data-act="reset" ${isRunning ? 'disabled' : ''}>Repartir du 1er sous-agent</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="up" ${idx === 0 ? 'disabled' : ''}>Monter dans la file</button>
        <button type="button" class="row-menu-item" role="menuitem" data-act="down" ${idx === projectOrder.length - 1 ? 'disabled' : ''}>Descendre dans la file</button>
      </div>
    </div>
  </details>`;

  const passStats = p.passStats || null;
  const passesCount = passStats ? (passStats.totalPasses || 0) : 0;
  const passesBadge = `<button type="button" class="count count-passes" data-act="evolution" data-passes-count="${passesCount}" title="${esc(buildPassStatsTooltip(passStats))} · Cliquer pour voir la courbe d’évolution"><b>${passesCount}</b> <span class="count-label">${esc(passesBadgeLabel(passesCount))}</span></button>`;

  const titleUrl = window.__showProjectTitleLink === false ? null : (p.projectUrl || p.githubUrl || null);
  const safeTitleUrl = titleUrl ? safeUrl(titleUrl) : '#';
  const titleHint = p.projectUrlSource === 'project'
    ? `Ouvrir le projet (${titleUrl})`
    : p.projectUrlSource === 'vitrine'
      ? `Ouvrir la page du projet depuis la Vitrine (${titleUrl})`
      : p.projectUrlSource === 'github' || (!p.projectUrlSource && p.githubUrl)
        ? `Ouvrir le dépôt GitHub (${titleUrl})`
        : p.name;
  const projectTitleHtml = safeTitleUrl !== '#'
    ? `<a class="project-title-link" href="${esc(safeTitleUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(titleHint)}">${esc(p.name)}</a>`
    : `<strong class="project-title-text">${esc(p.name)}</strong>`;

  return `<li class="project ${on ? '' : 'is-off'}" data-id="${esc(p.id)}" style="--accent-project:${esc(p.color)}">
    <div class="project-row">
      ${check}
      <div class="project-name">${projectTitleHtml}<span class="flags">${flags}</span><span class="next-task">${passesBadge}${p.nextTask ? `<span title="Prochain sous-agent : ${esc(p.nextTask.title)}">Ensuite : ${esc(p.nextTask.title)}</span>` : ''}</span></div>
      <div class="counts">${loading}${count(p.openIssues.length, p.openIssues.length > 1 ? 'issues' : 'issue')}${count(p.openPrs.length, 'PR')}</div>
      <div class="row-actions">${actions}</div>
    </div>
    ${listOpen ? renderOpenItems(p) : ''}
    ${expanded.has(p.id) ? renderDetails(p) : ''}
  </li>`;
}

function renderProjects() {
  if (projectsData.length === 0) {
    workSummary.textContent = 'Un projet est un dossier Git de ton PC.';
    projectsEl.innerHTML = `<li class="empty">Aucun projet configuré pour l’instant.
      <button type="button" class="btn btn-primary" data-open-setup="projects">Ajouter un projet</button></li>`;
    return;
  }
  if (!isRunning && queue.length === 0) document.title = baseTitle();
  syncProjectOrder();

  // Ne pas écraser une saisie en cours dans les réglages d'un projet.
  if (projectsEl.contains(document.activeElement) && document.activeElement.type === 'number') return;

  const openMenuEl = projectsEl.querySelector('.row-menu[open]');
  const openMenuId = openMenuEl ? openMenuEl.dataset.projectMenu : null;
  const scroll = projectsEl.scrollTop;
  projectsEl.innerHTML = projectOrder
    .map((id, idx) => renderProject(projectsData.find((p) => p.id === id), idx))
    .join('');
  projectsEl.scrollTop = scroll;
  markWorkingProjects();
  if (openMenuId) {
    const nextMenu = projectsEl.querySelector(`.row-menu[data-project-menu="${CSS.escape(openMenuId)}"]`);
    if (nextMenu) {
      nextMenu.open = true;
      positionRowMenu(nextMenu);
    }
  }

  const issues = projectsData.reduce((n, p) => n + (p.openIssues?.length || 0), 0);
  const prs = projectsData.reduce((n, p) => n + (p.openPrs?.length || 0), 0);
  const totalPasses = projectsData.reduce((n, p) => n + (p.passStats?.totalPasses || 0), 0);
  const blind = projectsData.filter((p) => p.ghError).length;
  const open = issues + prs === 0
    ? 'Aucune issue ni PR ouverte'
    : `${issues} issue${issues > 1 ? 's' : ''} et ${prs} PR à traiter`;
  const passesSuffix = totalPasses > 0 ? ` · ${totalPasses} ${passesBadgeLabel(totalPasses)} cumulées` : '';
  workSummary.textContent = (blind ? `${open}, mais GitHub est injoignable pour ${blind} projet${blind > 1 ? 's' : ''}` : open) + passesSuffix;
  updateSelectionButtons();
  updateBulkGit();
  renderLaunch();
}

const commitAllBtn = $('btn-commit-all');
const pushAllBtn = $('btn-push-all');
const fixAllIssuesBtn = $('btn-fix-all-issues');
fixAllIssuesBtn.addEventListener('click', () => {
  const projects = directIssueTargets().map((p) => p.id);
  if (!projects.length) return;
  return startSingleRun({ projects, directIssueFix: true, dryRun: dryRunInput.checked }, null, fixAllIssuesBtn)
    .finally(updateBulkGit);
});

function directIssueTargets() {
  return selectedProjects().filter((p) => p.githubUrl);
}
const batchIssueBtn = $('btn-batch-issue');
const deploySelectedBtn = $('btn-deploy-selected');

/** Projets cochés sur leur branche de travail, concernés par un commit ou un push groupé. */
function bulkTargets(kind) {
  return selectedProjects().filter((p) => p.branch === p.workBranch && (kind === 'commit' ? p.dirty : p.ahead > 0));
}

/** Projets actuellement cochés dans la liste. */
function selectedProjects() {
  return projectOrder
    .map((id) => projectsData.find((p) => p.id === id))
    .filter((p) => p && !excluded.has(p.id) && p.exists);
}

/** Projets sélectionnés prêts à être déployés les uns après les autres. */
function deployBatchTargets() {
  return projectOrder
    .map((id) => projectsData.find((p) => p.id === id))
    .filter((p) => p
      && !excluded.has(p.id)
      && p.exists
      && p.deployType
      && p.deployType !== 'none'
      && p.branch === p.workBranch
      && !p.dirty
      && p.deployment?.eligible);
}

function updateBulkGit() {
  const c = bulkTargets('commit').length;
  const u = bulkTargets('push').length;
  const commitLabel = window.__commitSelectedLabel || 'Commiter la sélection';
  const pushLabel = window.__pushSelectedLabel || 'Pousser la sélection';
  commitAllBtn.disabled = isRunning || c === 0;
  pushAllBtn.disabled = isRunning || u === 0;
  commitAllBtn.textContent = c ? `${commitLabel} (${c})` : commitLabel;
  pushAllBtn.textContent = u ? `${pushLabel} (${u})` : pushLabel;
  fixAllIssuesBtn.hidden = window.__allowDirectIssueFix === false;
  fixAllIssuesBtn.disabled = isRunning || !allowedPools.length || !directIssueTargets().length;
  fixAllIssuesBtn.textContent = window.__directIssueFixAll || 'Corriger les issues de la sélection';
  if (batchIssueBtn) {
    const allowed = window.__allowBatchIssue !== false;
    batchIssueBtn.hidden = !allowed;
    const sel = selectedProjects();
    const label = window.__batchIssueButtonLabel || 'Appliquer à la sélection';
    batchIssueBtn.disabled = !allowed || sel.length === 0;
    batchIssueBtn.textContent = sel.length ? `${label} (${sel.length})` : label;
    batchIssueBtn.title = sel.length
      ? `Créer une même issue GitHub sur : ${sel.map((p) => p.name).join(', ')}`
      : 'Coche un ou plusieurs projets pour leur appliquer une même correction via une issue GitHub.';
  }
  if (deploySelectedBtn) {
    const allowed = window.__allowBatchDeploy !== false;
    deploySelectedBtn.hidden = !allowed;
    const targets = deployBatchTargets();
    const label = window.__deploySelectedLabel || 'Déployer la sélection';
    deploySelectedBtn.disabled = !allowed || isRunning || targets.length === 0;
    deploySelectedBtn.textContent = targets.length ? `${label} (${targets.length})` : label;
    deploySelectedBtn.title = targets.length
      ? `Déployer successivement : ${targets.map((p) => p.name).join(', ')}`
      : 'Coche des projets configurés, propres, sur leur branche de travail et ayant un nouveau commit prêt à déployer.';
  }
}

async function bulkGit(kind, btn) {
  const targets = bulkTargets(kind);
  if (!targets.length) return;
  let message;
  if (kind === 'commit') {
    message = window.prompt(`Message de commit pour ${targets.length} projet(s) :`, 'chore: sauvegarde locale avant auto-improve');
    if (message === null) return;
  } else if (!window.confirm(`Pousser ${targets.length} projet(s) (${targets.map((p) => p.name).join(', ')}) vers origin ?\n\nAttention : un push sur la branche de travail peut déclencher un déploiement en production.`)) {
    return;
  }
  showError('');
  await withButtonLoading(btn, kind === 'commit' ? 'Commit…' : 'Envoi…', async () => {
    const errors = [];
    for (const p of targets) {
      const res = kind === 'commit'
        ? await postJson('/api/commit', { projectId: p.id, message })
        : await postJson('/api/push', { projectId: p.id });
      if (!res.ok) errors.push(`${p.name} : ${res.data.error || 'échec'}`);
    }
    showError(errors.join('\n'));
    await refreshStatus();
  });
}

commitAllBtn.addEventListener('click', () => bulkGit('commit', commitAllBtn).finally(updateBulkGit));
pushAllBtn.addEventListener('click', () => bulkGit('push', pushAllBtn).finally(updateBulkGit));

async function deploySelectedProjects(btn) {
  const targets = deployBatchTargets();
  if (!targets.length) return;
  const items = [];
  const summary = [];
  for (const p of targets) {
    let version = null;
    if (p.deployType === 'yunohost' && p.deployment?.code !== 'retry') {
      const parts = (p.currentVersion || '0.3.0').split('.').map(Number);
      const suggested = parts.length === 3 ? `${parts[0]}.${parts[1]}.${parts[2] + 1}` : '0.3.1';
      version = window.prompt(
        `Version à publier pour ${p.name} (YunoHost, actuelle : ${p.currentVersion || '?'}) :`,
        suggested,
      );
      if (version === null) return;
    }
    items.push({ projectId: p.id, version });
    summary.push(version ? `${p.name} (v${version.replace(/^v/, '')})` : p.name);
  }
  const ok = window.confirm(
    `Déployer ${items.length} projet(s) en production les uns après les autres ?\n\n${summary.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
  );
  if (!ok) return;
  showError('');
  await withButtonLoading(btn, 'Déploiement…', async () => {
    const res = await postJson('/api/deploy-batch', { items });
    if (!res.ok) {
      showError(res.data.error || 'Échec du lancement du déploiement groupé.');
      if (res.status === 409) await refreshStatus();
    }
  });
}

if (batchIssueBtn) {
  batchIssueBtn.addEventListener('click', () => {
    if (typeof openBatchIssueModal === 'function') openBatchIssueModal();
  });
}

if (deploySelectedBtn) {
  deploySelectedBtn.addEventListener('click', () => deploySelectedProjects(deploySelectedBtn));
}

async function commitProject(p, btn) {
  const message = window.prompt('Message de commit :', 'chore: sauvegarde locale avant auto-improve');
  if (message === null) return;
  await withButtonLoading(btn, 'Commit…', async () => {
    const res = await postJson('/api/commit', { projectId: p.id, message });
    showError(res.ok ? '' : (res.data.error || 'Échec du commit.'));
    await refreshStatus();
  });
}

async function pushProject(p, btn) {
  const ok = window.confirm(
    `Pousser ${p.ahead} commit(s) de ${p.name} vers origin/${p.workBranch} ?\n\nAttention : un push sur ${p.workBranch} peut déclencher le déploiement en production.`,
  );
  if (!ok) return;
  await withButtonLoading(btn, 'Envoi…', async () => {
    const res = await postJson('/api/push', { projectId: p.id });
    showError(res.ok ? '' : (res.data.error || 'Échec du push.'));
    await refreshStatus();
  });
}

async function mergePrProject(p, number, btn) {
  const pr = p.openPrs.find((x) => x.number === number);
  if (!pr) return;
  const ok = window.confirm(`Fusionner la PR #${number} « ${pr.title} » dans ${pr.baseRefName} sur GitHub ?\n\nLa fusion est faite sur GitHub (commit de fusion) et ne peut pas être annulée d'ici.`);
  if (!ok) return;
  await withButtonLoading(btn, 'Fusion…', async () => {
    const res = await postJson('/api/pr-merge', { projectId: p.id, number });
    showError(res.ok ? '' : (res.data.error || 'Échec de la fusion.'));
    await refreshStatus();
  });
}

async function deployProject(p, btn) {
  let version = null;
  if (p.deployment?.code === 'retry') {
    if (!window.confirm(p.deployment.message)) return;
  } else if (p.deployType === 'yunohost') {
    const parts = (p.currentVersion || '0.3.0').split('.').map(Number);
    const suggested = parts.length === 3 ? `${parts[0]}.${parts[1]}.${parts[2] + 1}` : '0.3.1';
    version = window.prompt(
      `Publier une nouvelle version de ${p.name} pour YunoHost (actuelle : ${p.currentVersion || '?'}) :\n\nCela va lancer npm test, tagger vX.Y.Z, créer la release GitHub et mettre à jour YunoHost.`,
      suggested,
    );
    if (version === null) return;
  } else if (!window.confirm(`Déployer ${p.name} en production ?\n\n${window.__deployGithubHelp || 'Lance ton workflow GitHub Actions sur les commits déjà poussés.'}`)) {
    return;
  }
  showError('');
  await withButtonLoading(btn, 'Déploiement…', async () => {
    const res = await postJson('/api/deploy', { projectId: p.id, version });
    if (!res.ok) {
      showError(res.data.error || 'Échec du lancement du déploiement.');
      if (res.status === 409) await refreshStatus();
    }
  });
}

async function resetProject(p, btn) {
  if (!window.confirm(`Réinitialiser le compteur de sous-agents de ${p.name} au premier sous-agent ?`)) return;
  await withButtonLoading(btn, 'Réinitialisation…', async () => {
    const res = await postJson('/api/reset', { projectId: p.id });
    if (res.ok) await refreshStatus();
    else showError(res.data.error || res.data.output || 'Échec de la réinitialisation.');
  });
}

function moveProject(id, dir) {
  const idx = projectOrder.indexOf(id);
  const target = idx + dir;
  if (idx < 0 || target < 0 || target >= projectOrder.length) return;
  [projectOrder[idx], projectOrder[target]] = [projectOrder[target], projectOrder[idx]];
  savePrefs();
  renderProjects();
}

/* Le menu flotte au-dessus des panneaux : une liste courte ou défilante ne le coupe pas. */
function positionRowMenu(menu) {
  if (!menu?.open) return;
  const panel = menu.querySelector('.row-menu-panel');
  const trigger = menu.querySelector('.row-menu-trigger')?.getBoundingClientRect();
  if (!panel || !trigger) return;
  panel.style.top = panel.style.left = '0'; // mesure sans contrainte du bord de l'écran
  const { width, height } = panel.getBoundingClientRect();
  const gap = 6;
  const below = trigger.bottom + gap;
  const fitsBelow = below + height <= window.innerHeight - gap;
  const top = fitsBelow ? below : Math.max(gap, trigger.top - gap - height);
  const left = Math.min(Math.max(gap, trigger.right - width), window.innerWidth - width - gap);
  panel.style.top = `${Math.round(top)}px`;
  panel.style.left = `${Math.round(left)}px`;
}

/* Au défilement, le menu suit son bouton et se ferme quand celui-ci sort de la liste. */
function followOpenRowMenu() {
  const menu = projectsEl.querySelector('.row-menu[open]');
  if (!menu) return;
  const trigger = menu.querySelector('.row-menu-trigger').getBoundingClientRect();
  const list = projectsEl.getBoundingClientRect();
  const panel = projectsEl.closest('.panel').getBoundingClientRect();
  const top = Math.max(0, list.top, panel.top);
  const bottom = Math.min(window.innerHeight, list.bottom, panel.bottom);
  if (trigger.bottom < top || trigger.top > bottom) menu.open = false;
  else positionRowMenu(menu);
}
window.addEventListener('scroll', followOpenRowMenu, true);
window.addEventListener('resize', followOpenRowMenu);

function closeAllRowMenus(except = null) {
  projectsEl.querySelectorAll('.row-menu[open]').forEach((menu) => {
    if (menu !== except) menu.open = false;
  });
}

async function openFolderProject(p, btn) {
  showError('');
  const prevDisabled = btn ? btn.disabled : false;
  if (btn) btn.disabled = true;
  try {
    const res = await postJson('/api/open-folder', { projectId: p.id });
    if (!res.ok) showError(res.data?.error || 'Impossible d’ouvrir le dossier local.');
  } finally {
    if (btn) btn.disabled = prevDisabled;
  }
}

projectsEl.addEventListener('toggle', (e) => {
  const menu = e.target;
  if (!(menu instanceof HTMLDetailsElement) || !menu.classList.contains('row-menu')) return;
  if (menu.open) {
    closeAllRowMenus(menu);
    positionRowMenu(menu);
  }
}, true);

document.addEventListener('click', (e) => {
  if (!e.target.closest('.row-menu')) closeAllRowMenus();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const openMenu = projectsEl.querySelector('.row-menu[open]');
  if (!openMenu) return;
  openMenu.open = false;
  openMenu.querySelector('.row-menu-trigger')?.focus();
});

projectsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const p = projectsData.find((x) => x.id === btn.closest('[data-id]').dataset.id);
  if (!p) return;
  const parentMenu = btn.closest('.row-menu');
  if (parentMenu) {
    parentMenu.open = false;
  }
  const one = { projects: [p.id], catalogIterations: 0, runIssues: false, runPrs: false, dryRun: dryRunInput.checked };
  const act = btn.dataset.act;
  if (act === 'open-items') {
    openLists.set(p.id, !(openLists.get(p.id) ?? openItemsByDefault));
    renderProjects();
    projectsEl.querySelector(`[data-id="${CSS.escape(p.id)}"] .count[data-act="open-items"]`)?.focus();
  } else if (act === 'more') {
    if (expanded.has(p.id)) expanded.delete(p.id); else expanded.add(p.id);
    renderProjects();
    projectsEl.querySelector(`[data-id="${CSS.escape(p.id)}"] .row-menu-trigger`)?.focus();
  } else if (act === 'cure') openCureModal(p);
  else if (act === 'open-folder') openFolderProject(p, btn);
  else if (act === 'fix') startSingleRun({ ...one, directIssueFix: true, specificIssue: Number(btn.dataset.issue) }, null, btn);
  else if (act === 'fix-all') startSingleRun({ ...one, directIssueFix: true }, null, btn);
  else if (act === 'audit') startSingleRun({ ...one, runPrs: true }, null, btn);
  else if (act === 'fix-pr') startSingleRun({ ...one, fixPr: Number(btn.dataset.pr) }, null, btn);
  else if (act === 'merge-pr') mergePrProject(p, Number(btn.dataset.pr), btn);
  else if (act === 'commit') commitProject(p, btn);
  else if (act === 'push') pushProject(p, btn);
  else if (act === 'deploy') deployProject(p, btn);
  else if (act === 'reset') resetProject(p, btn);
  else if (act === 'unlock') removeProjectLock(p.id, btn);
  else if (act === 'tasks') openTasksModal(p.id);
  else if (act === 'idea') openIdeaModal(p.id);
  else if (act === 'map') openMap(p.id);
  else if (act === 'evolution' && typeof window.openEvolution === 'function') window.openEvolution(p.id);
  else if (act === 'patches') openPatchModal(p.id);
  else if (act === 'issue') openIssueModal(p.id, Number(btn.dataset.issue));
  else if (act === 'retry') retryPatch(p.id, btn.dataset.patch, null, btn);
  else if (act === 'up') moveProject(p.id, -1);
  else if (act === 'down') moveProject(p.id, 1);
  else if (act === 'ov-reset') {
    delete perProjectOverrides[p.id];
    savePrefs();
    renderProjects();
  }
});

projectsEl.addEventListener('change', (e) => {
  const el = e.target;
  const row = el.closest('[data-id]');
  if (!row) return;
  const id = row.dataset.id;
  if (el.hasAttribute('data-include')) {
    if (el.checked) excluded.delete(id); else excluded.add(id);
    row.classList.toggle('is-off', !el.checked);
    savePrefs();
    updateSelectionButtons();
    updateBulkGit();
    renderLaunch();
  } else if (el.dataset.ov) {
    const key = el.dataset.ov;
    const next = { ...(perProjectOverrides[id] || {}) };
    if (el.type === 'checkbox') next[key] = el.checked;
    else if (el.value === '') delete next[key];
    else next[key] = Math.max(0, Math.min(20, Number(el.value) || 0));
    if (Object.keys(next).length) perProjectOverrides[id] = next; else delete perProjectOverrides[id];
    savePrefs();
    renderLaunch();
  }
});

function updateSelectionButtons() {
  const existing = projectsData.filter((p) => p.exists);
  const selectedCount = existing.filter((p) => !excluded.has(p.id)).length;
  const allOn = existing.length > 0 && selectedCount === existing.length;
  const noneOn = existing.length > 0 && selectedCount === 0;
  const openOn = !allOn && !noneOn && existing.every((p) => {
    const hasOpen = (p.openIssues?.length || 0) + (p.openPrs?.length || 0) > 0;
    return excluded.has(p.id) !== hasOpen;
  });
  const state = { all: allOn, open: openOn, none: noneOn };
  document.querySelectorAll('[data-select]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Boolean(state[btn.dataset.select])));
  });
  // Un point signale qu'un commit ou un envoi attend sur les projets cochés.
  $('bulk-menu').classList.toggle('has-warn', bulkTargets('commit').length + bulkTargets('push').length > 0);
  $('bulk-menu-label').textContent = selectedCount ? `Agir sur ${selectedCount > 1 ? `les ${selectedCount} projets cochés` : 'le projet coché'}` : 'Actions groupées';
}

document.querySelectorAll('[data-select]').forEach((btn) => {
  btn.addEventListener('click', () => {
    excluded.clear();
    for (const p of projectsData) {
      const hasOpen = (p.openIssues?.length || 0) + (p.openPrs?.length || 0) > 0;
      if (btn.dataset.select === 'none' || (btn.dataset.select === 'open' && !hasOpen)) excluded.add(p.id);
    }
    savePrefs();
    renderProjects();
  });
});

/* ---------- Lancement ---------- */

let launchLabel = 'Lancer le cycle';

function renderLaunch() {
  const ids = selectedProjectIds();
  const catalog = Number(catalogInput.value) || 0;
  const maxIssues = Number(maxIssuesInput.value) || 1;
  // En boucle, on compte les étapes d'un tour : une passe par projet au plus.
  const loop = runMode === 'entretien' && untilTypeInput.value !== 'count' && !dryRunInput.checked;
  const cureMode = runMode === 'cure';
  const steps = cureMode ? ids.length : ids.reduce((sum, id) => {
    if (runMode === 'issues') return sum + maxIssues;
    const ov = perProjectOverrides[id] || {};
    const passes = Number(ov.catalogIterations ?? (loop ? 1 : catalog));
    return sum
      + (loop ? Math.min(1, passes) : passes)
      + ((ov.runIssues ?? runIssuesInput.checked) ? maxIssues : 0)
      + ((ov.runPrs ?? runPrsInput.checked) ? 1 : 0);
  }, 0);

  const model = modelsOfPool(pool).find((m) => m.id === currentModel());
  const members = teamMembers();
  const modelName = members.length > 1
    ? `${members.length} modèles à tour de rôle`
    : (model ? model.label.replace(/\s*\(défaut\)/i, '') : 'aucun modèle');
  const w = poolWindows(pool);
  const low = w.error || members.length > 1 ? null : [['5 h', w.short], ['7 j', w.long]]
    .map(([name, win]) => ({ name, s: windowStats(win) }))
    .find((x) => x.s && x.s.tone !== 'ok');

  $('launch-label').textContent = isRunning
    ? 'Cycle en cours'
    : (dryRunInput.checked ? 'Simuler' : (cureMode ? 'Lancer la Cure' : launchLabel));
  const end = untilTypeInput.value === 'time'
    ? `jusqu’à ${untilAtInput.value ? fmtClock(untilAtInput.value) : '?'}`
    : (untilTypeInput.value === 'pace'
      ? `tant que les tokens dépassent le temps (${untilWindowInput.value === '5h' ? '5 h' : '7 j'})`
      : `jusqu’à 0 % ${untilWindowInput.value === '5h' ? 'sur 5 h' : 'sur la semaine'}`);
  const names = ids.map((id) => projectsData.find((p) => p.id === id).name);
  const goal = document.querySelector(`[data-run-mode="${runMode}"] [data-mode-label]`).textContent;
  const b = (text) => `<b>${esc(text)}</b>`;
  const size = cureMode
    ? `${Number(cureInput.value) || 1} correction${Number(cureInput.value) > 1 ? 's' : ''} au plus ${ids.length > 1 ? 'chacun' : ''}`.trim()
    : loop
      ? `${steps} étape${steps > 1 ? 's' : ''} par tour, ${end}`
      : `${steps} étape${steps > 1 ? 's' : ''} au plus`;
  // Une seule phrase résume tous les choix.
  let detail = `${b(goal)} sur ${b(names.length > 2 ? `${names.length} projets` : names.join(' et '))} avec ${b(modelName)}, ${esc(size)}.`;
  if (projectsData.length && ids.length === 0) detail = 'Coche au moins un projet.';
  else if (!projectsData.length) detail = 'Ajoute un premier projet pour commencer.';
  else if (!allowedPools.length) detail = 'Aucun moteur IA autorisé dans les Paramètres.';
  else if (steps === 0) detail = 'Ajoute au moins une passe.';
  else if (low) detail += ` <span class="flag-warn">Attention, il reste ${low.s.tokens} % de tokens sur ${low.name}.</span>`;
  if ($('launch-detail').innerHTML !== detail) $('launch-detail').innerHTML = detail;
  if (typeof renderPlan === 'function') renderPlan();
  btnStart.disabled = isRunning || allowedPools.length === 0 || ids.length === 0 || steps === 0;
}

document.querySelectorAll('[data-step]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const input = $(btn.dataset.for);
    const value = (Number(input.value) || 0) + Number(btn.dataset.step);
    input.value = Math.max(Number(input.min), Math.min(Number(input.max), value));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
});

runForm.addEventListener('change', (e) => {
  if (e.target === shutdownInput) return;
  renderUntil();
  updateAdvancedSummary();
  savePrefs();
  renderProjects();
  renderLaunch();
});
runForm.addEventListener('input', renderLaunch);
for (const btn of document.querySelectorAll('[data-run-mode]')) {
  btn.addEventListener('click', () => {
    setRunMode(btn.dataset.runMode);
    savePrefs();
    updateAdvancedSummary();
    renderLaunch();
    if (!isRunning) setRunView('plan');
  });
}

runForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');
  const projects = selectedProjectIds();
  if (projects.length === 0) {
    showError('Coche au moins un projet.');
    return;
  }

  btnStart.disabled = true;
  $('launch-label').textContent = 'Démarrage…';
  const res = await postJson('/api/run', {
    projects,
    mode: runMode,
    cureCorrections: Number(cureInput.value),
    cureReprise: cureResumeInput.checked,
    catalogIterations: runMode === 'issues' ? 0 : Number(catalogInput.value),
    runIssues: runMode === 'issues' || runIssuesInput.checked,
    maxIssues: Number(maxIssuesInput.value),
    runPrs: runMode !== 'issues' && runPrsInput.checked,
    balancePasses: balancePassesInput ? balancePassesInput.checked : false,
    dryRun: dryRunInput.checked,
    ...engineChoice(),
    until: runMode === 'entretien' ? untilChoice() : { type: 'count' },
    // Les réglages par projet portent sur l'entretien ; en mode Issues, seul le moteur propre à un projet compte.
    perProject: runMode === 'issues'
      ? Object.fromEntries(Object.entries(perProjectOverrides).map(([id, { provider, model, maxIssues }]) => [id, { provider, model, maxIssues }]))
      : perProjectOverrides,
  });
  if (!res.ok) {
    showError(res.data.error || 'Impossible de démarrer.');
    renderLaunch();
  } else {
    removedLockProjects.clear();
  }
});

async function startSingleRun(payload, modalToClose, btn) {
  if (!allowedPools.length) {
    showError('Aucun moteur IA autorisé dans les paramètres.');
    return;
  }
  showError('');
  await withButtonLoading(btn, 'Lancement…', async () => {
    const res = await postJson('/api/run', { ...engineChoice(), ...payload });
    modalToClose?.close();
    if (!res.ok) showError(res.data.error || 'Impossible de démarrer.');
    else if (res.data.warning) showError(res.data.warning);
  });
}

/* ---------- Suivi ---------- */

function isLockErrorStep(step) {
  if (step.status !== 'failed') return false;
  const detail = step.detail || '';
  const log = logsByStep[step.id] || '';
  return /\.auto-improve[\\/]run\.lock/.test(detail) || /\.auto-improve[\\/]run\.lock/.test(log);
}

async function removeProjectLock(projectId, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Suppression…';
  }
  const res = await postJson('/api/remove-lock', { projectId });
  if (!res.ok) {
    showError(res.data.error || 'Impossible de supprimer run.lock.');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Déverrouiller';
    }
    return;
  }
  showError('');
  removedLockProjects.add(projectId);
  await refreshStatus();
  renderSteps();
}

function stepState(step) {
  if (step.status === 'pending') return ['', 'En attente'];
  if (step.status === 'running') return ['now', 'En cours'];
  if (step.status === 'skipped') return ['', step.outcome || 'Ignoré'];
  if (step.status === 'failed' || step.outcome === 'échec') return ['bad', step.outcome || 'Échec'];
  return ['ok', step.outcome === 'commit' ? 'Commit' : (step.outcome || 'Terminé')];
}

function renderRecent() {
  if (recentRuns.length === 0) {
    return '<li class="empty">Aucun cycle pour l’instant. Les étapes et le journal s’afficheront ici.</li>';
  }
  const rows = recentRuns.map((r) => {
    const tokens = Object.values(r.tokenUsageByModel || {}).reduce((n, u) => n + (u.totalTokens || 0), 0);
    const result = r.interrupted
      ? '<span class="bad">Interrompu</span>'
      : r.failedCount > 0
      ? `<span class="bad">${r.failedCount} échec${r.failedCount > 1 ? 's' : ''}</span>`
      : `<span class="ok">Sans échec</span>`;
    const counts = typeof r.achievedCount === 'number'
      ? `${r.achievedCount} atteint${r.achievedCount > 1 ? 's' : ''}${r.notAchievedCount > 0 ? `, ${r.notAchievedCount} non atteint${r.notAchievedCount > 1 ? 's' : ''}` : ''} sur ${r.stepsCount} étape${r.stepsCount > 1 ? 's' : ''}`
      : `${r.commitsCount} succès sur ${r.stepsCount} étape${r.stepsCount > 1 ? 's' : ''}`;
    const date = new Date(r.finishedAt).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `<li class="recent"><button type="button" data-load-run="${esc(r.id)}">
      <strong>${esc(r.projects.join(', '))}</strong>${result}
      <small>${esc(date)} · ${counts}, ${fmtDuration(r.durationMs) || '0s'}${tokens ? `, ${fmtTokens(tokens)} tokens` : ''}</small>
    </button></li>`;
  }).join('');
  return `<li class="muted">Derniers cycles (clique pour revoir le journal)</li>${rows}`;
}

function stepIssueNumber(step) {
  if (Number.isInteger(step?.issueNumber) && step.issueNumber > 0) return step.issueNumber;
  if (step?.kind === 'issue') {
    const m = step.label?.match(/#(\d+)/);
    if (m) return Number(m[1]);
  }
  // Annoncé au début du journal ; en direct, le numéro est relevé à l'arrivée de la ligne.
  const log = (logsByStep[step?.id] || '').slice(0, 20_000);
  const m = log.match(/^=== .*: issue #(\d+) ===/m);
  return m ? Number(m[1]) : null;
}

function issueGithubUrl(projectId, number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return null;
  const project = projectsData.find((p) => p.id === projectId);
  const open = project?.openIssues?.find((i) => i.number === n);
  const knownUrl = safeUrl(open?.url);
  if (knownUrl !== '#') return knownUrl;
  const safe = project?.githubUrl ? safeUrl(`${project.githubUrl}/issues/${n}`) : '#';
  return safe === '#' ? null : safe;
}

function renderStepIssue(step) {
  const number = stepIssueNumber(step);
  if (!number) return '';
  const label = `Issue #${esc(number)}`;
  const canonicalUrl = safeUrl(step.issueUrl);
  const url = canonicalUrl !== '#' ? canonicalUrl : issueGithubUrl(step.projectId, number);
  return url
    ? `<a class="btn btn-sm" href="${esc(url)}" target="_blank" rel="noreferrer" title="Ouvrir l’issue #${esc(number)} sur GitHub">${label} ↗</a>`
    : `<span class="muted">${label}</span>`;
}

function stepSummaryOf(step, rawLog = '') {
  if (step?.summary && step.summary.objective && step.summary.achievedLabel) {
    return step.summary;
  }
  const log = String(rawLog || '');
  const head = log.slice(0, 2500);
  const objMatch = head.match(/^Objectif\s*:\s*(.+)$/m);
  let objective = objMatch?.[1]?.trim() || '';
  if (!objective) {
    const h = head.match(/^=== .*: ((?:tâche|sous-agent) \d+\/\d+|issue #\d+) ===\s*\n\[([^\]\n]*)\] ([^\n]*)/m);
    if (h) {
      const issue = h[1].match(/#(\d+)/)?.[1];
      const title = h[3].replace(/\s*\(zone sensible[^)]*\)\s*$/, '').trim();
      objective = issue ? `Résoudre l’issue #${issue} : ${title}` : title;
    }
  }
  if (!objective) {
    const kind = step?.kind;
    if (kind === 'issue') objective = step?.issueNumber ? `Résoudre l’issue GitHub #${step.issueNumber}` : (step?.label || 'Résoudre une issue GitHub');
    else if (kind === 'issues') objective = 'Corriger une issue GitHub ouverte (auto-improve)';
    else if (kind === 'prs') objective = step?.prFix ? `Corriger la Pull Request #${step.prFix}` : 'Analyser les Pull Requests ouvertes sur GitHub';
    else if (kind === 'deploy') objective = 'Déployer le projet en production';
    else if (kind === 'wrapup') objective = 'Vérifier, synchroniser Git et clôturer la journée';
    else if (kind === 'vitrine') objective = step.label || 'Mettre à jour la vitrine';
    else if (kind === 'retry') objective = 'Retenter un correctif précédemment refusé';
    else if (kind === 'cure') objective = step?.label || 'Cure du projet';
    else if (kind === 'task') objective = step?.label || 'Exécuter un sous-agent ciblé';
    else if (kind === 'catalog') objective = 'Exécuter une passe d’amélioration du catalogue';
    else objective = step?.label || 'Exécuter l’étape';
  }
  const status = step?.status || 'pending';
  const outcome = String(step?.outcome || '').trim().toLowerCase();
  const detail = String(step?.detail || '').trim();
  if (status === 'pending') return { objective, achieved: 'pending', achievedLabel: 'En attente', reason: '' };
  if (status === 'running') return { objective, achieved: 'running', achievedLabel: 'En cours', reason: '' };
  if (status === 'skipped') return { objective, achieved: 'skipped', achievedLabel: 'Ignoré', reason: detail || 'Étape ignorée avant exécution.' };
  if (status === 'failed' || outcome === 'échec' || outcome === 'interrompu') {
    const logErr = log.length > 4000 ? log.slice(-4000) : log;
    const errLine = logErr.split('\n').map((l) => l.trim()).reverse().find((l) => /^(Erreur\s*:|Refusé par|.*en échec\s*:|.*retour arrière\.|⏱ Délai dépassé)/i.test(l)) || '';
    return { objective, achieved: 'no', achievedLabel: 'Non', reason: detail || errLine || 'Échec sans détail enregistré.' };
  }
  if (outcome === 'partiel') return { objective, achieved: 'partial', achievedLabel: 'Partiellement', reason: detail || 'Seule une partie de l’objectif a été réalisée.' };
  if (['rien à faire', 'aucun changement', 'inchangé', 'déjà fait', 'aucune issue'].includes(outcome)) {
    return { objective, achieved: 'none', achievedLabel: 'Sans changement', reason: detail || 'Rien à traiter.' };
  }
  if (outcome === 'simulation') return { objective, achieved: 'yes', achievedLabel: 'Oui (simulation)', reason: '' };
  return { objective, achieved: 'yes', achievedLabel: 'Oui', reason: '' };
}

/* Une ligne par projet quand ses étapes se suivent ; sinon le nom reste sur chaque étape. */
function isGroupedByProject(steps) {
  const starts = steps.filter((s, i) => i === 0 || s.projectId !== steps[i - 1].projectId).length;
  return steps.length > 1 && starts === new Set(steps.map((s) => s.projectId)).size && steps.length > starts;
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(v);
}

const STEP_PROVIDER_LABELS = { claude: 'Claude', codex: 'ChatGPT', agy: 'Gemini (AGY)', grok: 'Grok' };

function stepUsageText(step) {
  if (!step) return '';
  const parts = [];
  const totalTokens = Object.values(step.tokenUsage || {}).reduce((n, u) => n + (Number(u?.totalTokens) || 0), 0);
  if (totalTokens > 0) parts.push(`${fmtTokens(totalTokens)} tokens`);
  const q = step.quotaUsage;
  if (q && typeof q === 'object') {
    if (typeof q.fiveHourPercent === 'number') parts.push(`5h : +${q.fiveHourPercent} %`);
    if (typeof q.sevenDayPercent === 'number') parts.push(`Hebdo : +${q.sevenDayPercent} %`);
    if (q.review && typeof q.review === 'object') {
      const rp = [];
      if (typeof q.review.fiveHourPercent === 'number') rp.push(`5h : +${q.review.fiveHourPercent} %`);
      if (typeof q.review.sevenDayPercent === 'number') rp.push(`Hebdo : +${q.review.sevenDayPercent} %`);
      if (rp.length > 0) {
        const label = STEP_PROVIDER_LABELS[q.review.provider] || q.review.provider || 'Relecture';
        parts.push(`${label} (${rp.join(' · ')})`);
      }
    }
  }
  return parts.join(' · ');
}

function renderSteps() {
  logZone.hidden = queue.length === 0;
  stepsList.classList.toggle('is-history', queue.length === 0);
  if (queue.length === 0) {
    stepsList.innerHTML = renderRecent();
    progressEl.innerHTML = '';
    pipelineProgress.textContent = '';
    return;
  }

  const done = queue.filter((s) => s.status === 'done' || s.status === 'failed' || s.status === 'skipped').length;
  pipelineProgress.textContent = `${done} étape${done > 1 ? 's' : ''} sur ${queue.length}`;
  progressEl.innerHTML = queue.map((s) => `<i class="${esc(s.status)}"></i>`).join('');

  const scroll = stepsList.scrollTop;
  const grouped = isGroupedByProject(queue);
  const lanesOf = (step) => {
    if (step.kind !== 'cure') return 1;
    if (step.swarm) return Number(planSettings['behavior.essaimAgents']) || 1;
    return step.label.endsWith('audit complet') ? 4 : 1;
  };
  const rail = (step) => (typeof railHtml === 'function' ? railHtml(lanesOf(step)) : '');
  stepsList.style?.setProperty('--rail', `${Math.min(6, Math.max(...queue.map(lanesOf))) * 13 + 7}px`);
  stepsList.innerHTML = queue
    .map((step, i) => {
      const [tone, stateLabel] = stepState(step);
      let lock = '';
      if (isLockErrorStep(step)) {
        lock = removedLockProjects.has(step.projectId)
          ? '<span class="ok">Déverrouillé</span>'
          : `<button type="button" class="btn btn-danger btn-sm" data-remove-lock="${esc(step.projectId)}">Déverrouiller</button>`;
      }
      const skip = step.status === 'running' && step.canSkip && globalThis.__allowSkipStep !== false
        ? '<button type="button" class="btn btn-sm" data-skip-step="' + esc(step.id) + '" data-skip-token="' + esc(step.skipToken) + '" ' + (step.skipRequested ? 'disabled' : '') + '>' + esc(globalThis.__skipStepLabel || 'Passer l’étape') + '</button>'
        : '';
      const issueLink = renderStepIssue(step);
      const summary = stepSummaryOf(step, logsByStep[step.id] || '');
      const usageText = step.status === 'pending' ? '' : stepUsageText(step);
      const detail = step.status === 'pending' ? '' : [step.detail || (step.status === 'running' ? 'Exécution…' : ''), step.model, step.reviewModel && `${globalThis.__reviewModelLabel || 'Modèle de contre-expertise'} · ${step.reviewModel}`].filter(Boolean).join(' · ');
      // Une étape à venir n'a rien à raconter ; le détail complet s'ouvre avec son journal.
      const summaryHtml = summary.achieved === 'pending' ? '' : `<div class="step-summary">
          ${summary.objective === step.label ? '' : `<div class="step-summary-row"><span class="step-summary-k">Objectif</span><span class="step-summary-v">${esc(summary.objective)}</span></div>`}
          <div class="step-summary-row is-achieved"><span class="step-summary-k">Atteint</span><span class="achieved-badge is-${esc(summary.achieved)}">${esc(summary.achievedLabel)}</span></div>
          ${usageText ? `<div class="step-summary-row step-quota-usage"><span class="step-summary-k">Conso</span><span class="step-summary-v">${esc(usageText)}</span></div>` : ''}
          ${summary.reason ? `<div class="step-summary-row is-reason"><span class="step-summary-k">Raison</span><span class="step-summary-v">${esc(summary.reason)}</span></div>` : ''}
          ${step.failureAnalysis ? `<div class="step-summary-row failure-analysis-badge"><span class="step-summary-k">Cause</span><span class="achieved-badge ${step.failureAnalysis.classification === 'structural' ? 'is-structural' : (step.failureAnalysis.classification === 'normal' ? 'is-normal' : 'is-none')}">${step.failureAnalysis.classification === 'structural' ? 'Structurel' : (step.failureAnalysis.classification === 'normal' ? 'Normal' : 'Indispo')}</span></div>` : ''}
        </div>`;
      const first = i === 0 || step.projectId !== queue[i - 1].projectId;
      const last = i === queue.length - 1 || step.projectId !== queue[i + 1].projectId;
      const head = grouped && first ? `<li class="step-project">${esc(step.projectName)}</li>` : '';
      const report = step.kind === 'cure' && /bilan$/.test(step.label) && step.status === 'done' && !step.dryRun
        ? `<button type="button" class="btn btn-sm" data-cure-report="${esc(step.projectId)}">Voir le bilan</button>` : '';
      const name = grouped ? '' : `<strong>${esc(step.projectName)}</strong> `;
      const label = grouped ? step.label.replace(/^Cure : (.)/, (_, c) => c.toUpperCase()) : step.label;
      return `${head}<li class="step is-${esc(tone || step.status)} ${step.id === selectedStepId ? 'is-selected' : ''} ${step.status === 'running' ? 'is-running' : ''} ${grouped ? (first ? 'is-first' : '') + (last ? ' is-last' : '') : ''}">
        ${rail(step)}
        <button type="button" class="step-open" data-step-id="${esc(step.id)}" title="${esc(step.detail || summary.objective)}">
          <span>${name}${esc(label)}</span>
          ${detail ? `<span class="step-meta">${esc(detail)}</span>` : ''}
          ${summaryHtml}
        </button>
        <span class="step-end">${issueLink}${report}${lock}${skip}<span>${fmtDuration(step.durationMs)}</span><span class="${tone}">${esc(stateLabel)}</span></span>
      </li>`;
    })
    .join('');
  stepsList.scrollTop = scroll;
  if (!selectedStepId && isRunning) {
    const running = stepsList.querySelector('.is-running');
    // Ne défile que si l'étape en cours sort du cadre : le début du projet reste visible.
    const bottom = running ? running.offsetTop - stepsList.offsetTop + running.offsetHeight : 0;
    if (bottom > stepsList.scrollTop + stepsList.clientHeight || bottom < stepsList.scrollTop) stepsList.scrollTop = bottom - stepsList.clientHeight * .7;
  }
}

let viewingRunId = null;

function renderFailureAnalysis(step) {
  const fa = step?.failureAnalysis;
  if (!fa) return '';
  const isStructural = fa.classification === 'structural';
  const isNormal = fa.classification === 'normal';
  const badgeClass = isStructural ? 'is-structural' : (isNormal ? 'is-normal' : 'is-none');
  const badgeLabel = isStructural
    ? 'Échec structurel / évitable'
    : (isNormal ? 'Échec normal' : 'Analyse indisponible');
  const issueHref = fa.issueUrl && /^https?:\/\//i.test(fa.issueUrl) ? fa.issueUrl : '';
  const actionHtml = isStructural
    ? (issueHref
      ? `<a class="btn btn-sm" href="${esc(issueHref)}" target="_blank" rel="noopener noreferrer">Issue #${esc(fa.issueNumber || 'créée')} ↗</a>`
      : `<button type="button" class="btn btn-sm" data-create-failure-issue="${esc(step.id)}">Créer une issue GitHub</button>`)
    : '';
  return `<div class="failure-analysis-box ${isStructural ? 'is-structural' : ''}">
    <div class="failure-analysis-head">
      <span class="achieved-badge ${badgeClass}">${esc(badgeLabel)}</span>
      ${fa.provider ? `<span class="muted">${esc(fa.provider)}${fa.model ? ` · ${esc(fa.model)}` : ''}</span>` : ''}
    </div>
    ${fa.cause ? `<div><strong>Cause :</strong> ${esc(fa.cause)}</div>` : ''}
    ${fa.recommendation ? `<div><strong>Piste :</strong> ${esc(fa.recommendation)}</div>` : ''}
    ${fa.error ? `<div class="muted">${esc(fa.error)}</div>` : ''}
    ${fa.issueError ? `<div class="bad">${esc(fa.issueError)}</div>` : ''}
    ${actionHtml ? `<div class="failure-analysis-actions">${actionHtml}</div>` : ''}
  </div>`;
}

async function createIssueFromFailure(stepId, btn) {
  const step = queue.find((s) => s.id === stepId);
  if (!step || !step.failureAnalysis) return;
  await withButtonLoading(btn, 'Création…', async () => {
    const res = await postJson('/api/failure-analysis/issue', {
      stepId,
      ...(viewingRunId ? { runId: viewingRunId } : {}),
    });
    if (!res.ok) {
      showError(res.data.error || 'Impossible de créer l’issue GitHub.');
      return;
    }
    step.failureAnalysis.issueUrl = res.data.url;
    step.failureAnalysis.issueNumber = res.data.number;
    delete step.failureAnalysis.issueError;
    renderSteps();
    renderLog();
  });
}

async function loadRun(id, btn) {
  const showLoadError = (message) => {
    if (historyModal.open) historyModalError.textContent = message;
    else showError(message);
  };
  historyModalError.textContent = '';
  await withButtonLoading(btn, null, async () => {
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(id)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.run) {
        showLoadError(data.error || 'Impossible de charger ce cycle.');
        return;
      }
      if (isRunning) return;
      viewingRunId = data.run.id || id;
      queue = data.run.queue || [];
      logsByStep = data.run.logsByStep || {};
      tokenUsageByModel = data.run.tokenUsageByModel || {};
      selectedStepId = null;
      shutdownPending = false;
      shutdownNotice = null;
      setRunningUi(false);
      renderSteps();
      renderLog();
      renderTokenUsage();
      if (typeof setRunView === 'function') setRunView('live');
      historyModal.close();
    } catch {
      showLoadError('Serveur injoignable lors du chargement du cycle.');
    }
  });
}

stepsList.addEventListener('click', async (e) => {
  const failureIssueBtn = e.target.closest('[data-create-failure-issue]');
  if (failureIssueBtn) {
    createIssueFromFailure(failureIssueBtn.dataset.createFailureIssue, failureIssueBtn);
    return;
  }
  const skip = e.target.closest('[data-skip-step]');
  if (skip) {
    await withButtonLoading(skip, null, async () => {
      const result = await postJson('/api/skip-step', { stepId: skip.dataset.skipStep, skipToken: skip.dataset.skipToken });
      if (!result.ok) showError(result.data.error || 'Impossible de passer cette étape.');
    });
    return;
  }
  const report = e.target.closest('[data-cure-report]');
  if (report) {
    const project = projectsData.find((p) => p.id === report.dataset.cureReport);
    if (project) openCureModal(project);
    return;
  }
  const lock = e.target.closest('[data-remove-lock]');
  if (lock) {
    removeProjectLock(lock.dataset.removeLock, lock);
    return;
  }
  const run = e.target.closest('[data-load-run]');
  if (run) {
    loadRun(run.dataset.loadRun, run);
    return;
  }
  const step = e.target.closest('[data-step-id]');
  if (!step) return;
  selectedStepId = selectedStepId === step.dataset.stepId ? null : step.dataset.stepId;
  renderSteps();
  renderLog();
  stepsList.querySelector(`[data-step-id="${CSS.escape(step.dataset.stepId)}"]`)?.focus();
});

logOutput.addEventListener('click', (e) => {
  const failureIssueBtn = e.target.closest('[data-create-failure-issue]');
  if (failureIssueBtn) {
    createIssueFromFailure(failureIssueBtn.dataset.createFailureIssue, failureIssueBtn);
  }
});

function getCurrentLogText() {
  if (queue.length === 0) return '';
  if (selectedStepId) {
    return logsByStep[selectedStepId] || '(aucune sortie pour le moment)';
  }
  const parts = [];
  for (const step of queue) {
    const text = logsByStep[step.id];
    if (!text && step.status === 'pending') continue;
    parts.push(`===== [${step.projectName}] ${step.label} (${step.outcome || step.status}) =====\n${text || step.detail || '(aucune sortie)'}`);
  }
  return parts.join('\n\n');
}

function extractLogSummary(rawText) {
  // Seules l'entête (début) et la conclusion (fin) contiennent les repères du résumé : inutile de découper 500 ko.
  const headLines = rawText.slice(0, 2500).split('\n');
  const tailLines = rawText.length > 4000 ? rawText.slice(-4000).split('\n') : headLines;
  const title = headLines.find((l) => /^=== .+ ===$/.test(l.trim()) && !l.includes('Résultat :'))?.replace(/^===|===$/g, '').trim() || '';
  const areaLine = headLines.find((l) => /^\[[^\]]+\]\s+.+/.test(l.trim()))?.trim() || '';
  const objective = headLines.find((l) => /^Objectif\s*:\s*/.test(l.trim()))?.replace(/^Objectif\s*:\s*/, '').trim() || '';
  const resIdx = tailLines.findIndex((l) => /^=== Résultat\s*:/.test(l.trim()));
  let outcome = '';
  let detail = '';
  if (resIdx >= 0) {
    outcome = tailLines[resIdx].match(/=== Résultat\s*:\s*([^=]+)===/i)?.[1]?.trim() || '';
    detail = tailLines.slice(resIdx + 1).map((l) => l.trim()).find((l) => l && !/^Journal\s*:/.test(l)) || '';
  }
  const errorLine = [...tailLines].reverse().find((l) => /^(Erreur\s*:|Refusé par|.*en échec\s*:|.*retour arrière\.|⏱ Délai dépassé)/i.test(l.trim()))?.trim() || '';
  return { title, areaLine, objective, outcome, detail, errorLine };
}

function formatSingleLogLine(line) {
  const safe = esc(line);
  const t = line.trim();
  if (line.startsWith('===== ') || /^=== .+ ===$/.test(t)) return `<span class="log-line-head">${safe}</span>`;
  if (/^(Objectif|Vérification|Contre-expertise par|Nouvelle tentative)\s*:?/i.test(t)) return `<span class="log-line-phase">${safe}</span>`;
  if (/^\[outil\]/i.test(t)) return `<span class="log-line-tool">${safe}</span>`;
  if (/^(\[avertissement\]|⏱|Constats non publiés)/i.test(t)) return `<span class="log-line-warn">${safe}</span>`;
  if (/^(Erreur|Error|FAIL|✖|❌|VERDICT\s*:\s*REJET)/i.test(t) || /en échec\s*:|retour arrière\.$/i.test(t)) return `<span class="log-line-err">${safe}</span>`;
  if (/^(✔|✅|VERDICT\s*:\s*OK|Issue créée|Commit créé|Release |Bascule automatique|Constats à publier)/i.test(t)) return `<span class="log-line-ok">${safe}</span>`;
  if (/^\+[^+]/.test(line)) return `<span class="log-line-diff-add">${safe}</span>`;
  if (/^-[^-]/.test(line)) return `<span class="log-line-diff-del">${safe}</span>`;
  return safe;
}

let logPrefixCache = { viewKey: '', prefixRaw: '', prefixHtml: '', prefixLines: 0 };

function formatLogHtml(rawText, viewKey = '', fullText = rawText) {
  const banners = [];
  const step = viewKey && viewKey !== '__all__' ? queue.find((s) => s.id === viewKey) : null;
  if (step) {
    const s = stepSummaryOf(step, fullText);
    const usageText = stepUsageText(step);
    const toneClass = s.achieved === 'no'
      ? 'log-banner-err'
      : (s.achieved === 'yes' ? 'log-banner-ok' : 'log-banner-info');
    banners.push(
      `<div class="log-banner log-summary ${toneClass}">`
      + `<div class="log-summary-row"><strong>Objectif initial :</strong> ${esc(s.objective)}</div>`
      + `<div class="log-summary-row"><strong>Objectif atteint ?</strong> <span class="achieved-badge is-${esc(s.achieved)}">${esc(s.achievedLabel)}</span></div>`
      + (usageText ? `<div class="log-summary-row step-quota-usage"><strong>Consommation :</strong> ${esc(usageText)}</div>` : '')
      + (s.reason ? `<div class="log-summary-row"><strong>Raison :</strong> ${esc(s.reason)}</div>` : '')
      + `</div>`
      + renderFailureAnalysis(step),
    );
  } else {
    const summary = extractLogSummary(fullText);
    if (summary.title || summary.objective) {
      const head = [summary.title, summary.areaLine].filter(Boolean).join(' — ');
      banners.push(
        `<div class="log-banner log-banner-info">`
        + (head ? `<strong>${esc(head)}</strong>` : '')
        + (summary.objective ? `<div class="log-banner-sub">Objectif : ${esc(summary.objective)}</div>` : '')
        + `</div>`,
      );
    }
    if (summary.outcome === 'échec' || (!summary.outcome && summary.errorLine)) {
      const reason = summary.detail || summary.errorLine || 'La tâche s’est terminée en échec.';
      banners.push(`<div class="log-banner log-banner-err"><strong>Échec</strong> : ${esc(reason)}</div>`);
    } else if (['commit', 'constats', 'déployé'].includes(summary.outcome)) {
      banners.push(`<div class="log-banner log-banner-ok"><strong>${esc(summary.outcome)}</strong>${summary.detail ? ` — ${esc(summary.detail)}` : ''}</div>`);
    }
  }

  if (fullText.length > rawText.length) {
    banners.push('<div class="log-banner">Seule la fin du journal est affichée. « Télécharger » donne le texte complet.</div>');
  }

  // Au-delà de ~200 ko, on échappe directement pour garder un affichage fluide.
  if (rawText.length > 200_000) {
    return `${banners.join('')}${esc(rawText)}`;
  }

  let startOffset = 0;
  let baseHtml = '';
  let baseLines = 0;
  if (
    logPrefixCache.viewKey === viewKey
    && logPrefixCache.prefixRaw.length > 0
    && rawText.startsWith(logPrefixCache.prefixRaw)
  ) {
    startOffset = logPrefixCache.prefixRaw.length;
    baseHtml = logPrefixCache.prefixHtml;
    baseLines = logPrefixCache.prefixLines;
  }

  const tail = rawText.slice(startOffset);
  const tailParts = tail.split('\n');
  if (baseLines + tailParts.length > 4000) {
    return `${banners.join('')}${esc(rawText)}`;
  }

  // On met en cache toutes les lignes complètes terminées par \n pour ne formater que le delta au prochain chunk SSE.
  if (tailParts.length > 1) {
    const completeLines = tailParts.slice(0, -1);
    const completeHtml = completeLines.map(formatSingleLogLine).join('\n') + '\n';
    logPrefixCache = {
      viewKey,
      prefixRaw: rawText.slice(0, rawText.length - tailParts[tailParts.length - 1].length),
      prefixHtml: baseHtml + completeHtml,
      prefixLines: baseLines + completeLines.length,
    };
    const lastHtml = formatSingleLogLine(tailParts[tailParts.length - 1]);
    return `${banners.join('')}${logPrefixCache.prefixHtml}${lastHtml}`;
  }

  const lastHtml = formatSingleLogLine(tailParts[0] || '');
  return `${banners.join('')}${baseHtml}${lastHtml}`;
}

function renderLogStreams() {
  if (!logStreams) return;
  const actives = queue.filter((s) => s.status === 'running');
  if (actives.length < 2) {
    logStreams.hidden = true;
    logStreams.innerHTML = '';
    return;
  }
  logStreams.hidden = false;
  const allBtn = `<button type="button" class="btn btn-sm ${selectedStepId ? '' : 'is-active'}" data-stream-id="">Tous (${actives.length})</button>`;
  const stepBtns = actives.map((s) => {
    const provider = s.provider ? ` · ${s.provider}` : '';
    return `<button type="button" class="btn btn-sm ${selectedStepId === s.id ? 'is-active' : ''}" data-stream-id="${esc(s.id)}">${esc(s.projectName)}${esc(provider)}</button>`;
  }).join('');
  logStreams.innerHTML = `${allBtn}${stepBtns}`;
}

logStreams?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-stream-id]');
  if (!btn) return;
  selectedStepId = btn.dataset.streamId || null;
  renderSteps();
  renderLog();
});

function renderLog() {
  if (queue.length === 0) return;

  renderLogStreams();

  const step = queue.find((s) => s.id === selectedStepId);
  const issue = renderStepIssue(step);
  if (selectedStepIssue.innerHTML !== issue) selectedStepIssue.innerHTML = issue;
  selectedStepIssue.hidden = !issue;
  if (selectedStepId) {
    btnAllLogs.hidden = false;
    selectedStepLabel.textContent = step ? `${step.projectName} : ${step.label}` : '';
  } else {
    btnAllLogs.hidden = true;
    selectedStepLabel.textContent = 'Journal complet';
  }

  const full = getCurrentLogText() || 'En attente de sortie…';
  const text = full.slice(logWindowStart(full));
  const html = formatLogHtml(text, selectedStepId || '__all__', full);
  if (html === renderedLog) return;
  renderedLog = html;
  logOutput.innerHTML = html;
  if (autoScroll) logOutput.scrollTop = logOutput.scrollHeight;
}

let renderedLog = null;

/** Seule la fin d'un long journal est affichée. Le début avance par paliers, pour ne pas tout remettre en forme à chaque ligne. */
function logWindowStart(text, max = 150_000, jump = 50_000) {
  if (text.length <= max) return 0;
  const from = Math.ceil((text.length - max) / jump) * jump;
  return text.indexOf('\n', from) + 1 || from;
}

function scheduleRenderLog() {
  if (logRenderRaf !== null) return;
  // Quelques fois par seconde suffisent pour suivre un journal, même quand plusieurs agents écrivent ensemble.
  logRenderRaf = setTimeout(() => {
    logRenderRaf = null;
    renderLog();
  }, 150);
}

function fmtRemainingTime(ms) {
  if (typeof ms !== 'number' || ms <= 0) return '0min';
  const totalMin = Math.floor(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days}j ${hours}h` : `${days}j`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}min`;
}

function fmtResetClock(resetsAt, remMs) {
  if (!resetsAt) return '';
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '';
  if (typeof remMs === 'number' && remMs > 20 * 3600 * 1000) {
    return d.toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

async function fetchUsage(url, force) {
  try {
    const res = await fetch(force ? `${url}?force=1` : url);
    return await res.json();
  } catch {
    return { available: false, error: 'Serveur injoignable' };
  }
}

function renderUsage() {
  renderPools();
  renderLaunch();
}

async function refreshClaudeUsage(force = false) {
  claudeUsageData = await fetchUsage('/api/claude-usage', force);
  renderUsage();
}

async function refreshAgyUsage(force = false) {
  agyUsageData = await fetchUsage('/api/agy-usage', force);
  renderUsage();
}

async function refreshCodexUsage(force = false) {
  codexUsageData = await fetchUsage('/api/codex-usage', force);
  renderUsage();
}

async function refreshGrokUsage() {
  grokUsageData = await fetchUsage('/api/grok-usage');
  renderUsage();
}

function refreshEngineUsages(engines, force = false) {
  const active = new Set((engines || []).filter(Boolean));
  if (active.size === 0) return;
  if (active.has('claude')) refreshClaudeUsage(force);
  if (active.has('agy')) refreshAgyUsage(force);
  if (active.has('codex')) refreshCodexUsage(force);
}

function tokenSummary(usageMap) {
  return Object.values(usageMap || {})
    .map((u) => {
      const cache = (u.cacheReadTokens || 0) + (u.cacheCreationTokens || 0);
      const tip = `Entrée ${u.inputTokens} · sortie ${u.outputTokens} · réflexion ${u.thinkingTokens || 0} · cache ${cache}`;
      return `<span title="${esc(tip)}"><b>${fmtTokens(u.totalTokens)}</b> tokens ${esc(u.model)}</span>`;
    })
    .join('');
}

function renderTokenUsage() {
  const html = tokenSummary(tokenUsageByModel);
  tokenUsageContent.innerHTML = html;
  tokenUsageContent.hidden = !html;
}

async function loadModels(force = false) {
  try {
    const res = await fetch(force ? '/api/models?force=1' : '/api/models');
    if (res.ok) availableModels = await res.json();
  } catch {
    // on garde les modèles de secours
  }
  renderPicker();
}

let statusRequestSeq = 0;

async function refreshStatus({ fast = false, force = false, projectId = null } = {}) {
  const seq = projectId ? 0 : ++statusRequestSeq;
  const params = new URLSearchParams();
  if (fast) params.set('fast', '1');
  if (force) params.set('force', '1');
  if (projectId) params.set('projectId', projectId);
  const qs = params.toString();
  try {
    const res = await fetch(qs ? `/api/status?${qs}` : '/api/status');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (!fast) showError(data.error || `Erreur serveur (${res.status}) lors du chargement du statut.`);
      return;
    }
    if (projectId && data.project) {
      const idx = projectsData.findIndex((p) => p.id === projectId);
      if (idx >= 0) projectsData[idx] = data.project;
      else projectsData.push(data.project);
    } else {
      if (seq < statusRequestSeq) return;
      projectsData = data.projects || [];
    }
    shutdownInput.checked = Boolean(data.shutdownOnFinish);
    keepAwakeInput.checked = Boolean(data.keepAwake);
    setRunningUi(Boolean(data.running));
    renderProjects();
  } catch {
    if (!fast) showError('Serveur injoignable lors du chargement du statut.');
  }
}

async function refreshRecent() {
  try {
    const res = await fetch('/api/history');
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({ runs: [] }));
    recentRuns = data.runs || [];
    if (queue.length === 0) renderSteps();
    return true;
  } catch {
    return false;
  }
}

/* ---------- Boutons globaux ---------- */

btnStop.addEventListener('click', async () => {
  btnStop.disabled = true;
  const res = await postJson('/api/stop');
  if (!res.ok) {
    showError(res.data.error || "Impossible d'arrêter le cycle.");
    btnStop.disabled = false;
  }
});

btnKill.addEventListener('click', async () => {
  btnKill.disabled = true;
  const res = await postJson('/api/stop', { force: true });
  if (!res.ok) {
    showError(res.data.error || "Impossible de forcer l'arrêt.");
    btnKill.disabled = false;
  }
});

shutdownInput.addEventListener('change', async () => {
  const next = shutdownInput.checked;
  shutdownInput.disabled = true;
  const res = await postJson('/api/shutdown-on-finish', { enabled: next });
  shutdownInput.checked = res.ok ? Boolean(res.data.enabled) : !next;
  shutdownInput.disabled = false;
});

keepAwakeInput.addEventListener('change', async () => {
  const next = keepAwakeInput.checked;
  keepAwakeInput.disabled = true;
  const res = await postJson('/api/keep-awake', { enabled: next });
  keepAwakeInput.checked = res.ok ? Boolean(res.data.enabled) : !next;
  keepAwakeInput.disabled = false;
});

btnCancelShutdown.addEventListener('click', async () => {
  showError('');
  await withButtonLoading(btnCancelShutdown, 'Annulation…', async () => {
    const res = await postJson('/api/shutdown-cancel');
    if (!res.ok) {
      showError(res.data.error || 'Impossible d’annuler l’extinction.');
      return;
    }
    shutdownPending = false;
    updateBanner();
  });
});

btnShutdownPc?.addEventListener('click', async () => {
  if (isRunning) {
    showError('Un cycle ou une opération est déjà en cours. Utilise « Éteindre le PC à la fin ».');
    return;
  }
  if (window.__requireConfirmBeforeShutdown !== false
    && !window.confirm('Éteindre le PC maintenant ? Un court délai te permettra encore d’annuler.')) return;
  showError('');
  await withButtonLoading(btnShutdownPc, 'Extinction…', async () => {
    const res = await postJson('/api/shutdown', {});
    if (!res.ok) {
      showError(res.data?.error || 'Impossible de programmer l’extinction du PC.');
      return;
    }
    shutdownPending = true;
    shutdownNotice = res.data?.message || 'Extinction du PC programmée.';
    updateBanner();
  });
});

async function waitForNewServer(oldBootId) {
  await new Promise((r) => setTimeout(r, 250));
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (r.ok) {
        const data = await r.json().catch(() => null);
        if (data?.ok && data.bootId && data.bootId !== oldBootId) {
          return true;
        }
      }
    } catch {
      // Serveur en cours de redémarrage.
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

btnStopServer.addEventListener('click', async () => {
  const msg = isRunning
    ? 'Un cycle ou une opération est en cours.\n\nArrêter le serveur, interrompre les tâches en cours et fermer cet onglet ?'
    : 'Arrêter le serveur Auto-Improve Master et fermer cet onglet ?';
  if (!window.confirm(msg)) return;
  showError('');
  btnStopServer.disabled = true;
  btnRestartServer.disabled = true;
  const origLabel = btnStopServer.textContent;
  btnStopServer.textContent = 'Arrêt…';
  eventSource?.close();
  const res = await postJson('/api/server/stop', {});
  if (!res.ok) {
    btnStopServer.disabled = false;
    btnRestartServer.disabled = false;
    btnStopServer.textContent = origLabel;
    connectEvents();
    showError(res.data?.error || 'Impossible d’arrêter le serveur.');
    return;
  }
  sseStatus.hidden = true;
  statusBanner.className = 'status status-idle';
  statusHeadline.textContent = 'Serveur arrêté';
  statusSubline.textContent = 'Tu peux fermer cet onglet.';
  btnStopServer.textContent = 'Serveur arrêté';
  window.close();
});

btnRestartServer.addEventListener('click', async () => {
  if (isRunning && !window.confirm('Un cycle ou une opération est en cours.\n\nRedémarrer le serveur et interrompre les tâches en cours ?')) {
    return;
  }
  showError('');
  btnRestartServer.disabled = true;
  btnStopServer.disabled = true;
  const origLabel = btnRestartServer.textContent;
  btnRestartServer.textContent = 'Redémarrage…';
  sseStatus.hidden = true;
  statusBanner.className = 'status status-idle';
  statusHeadline.textContent = 'Redémarrage du serveur…';
  statusSubline.textContent = 'La page va se recharger automatiquement.';
  eventSource?.close();
  const res = await postJson('/api/server/restart', {});
  if (!res.ok) {
    btnRestartServer.disabled = false;
    btnStopServer.disabled = false;
    btnRestartServer.textContent = origLabel;
    connectEvents();
    showError(res.data?.error || 'Impossible de redémarrer le serveur.');
    return;
  }
  const currentPort = String(window.location.port || (window.location.protocol === 'https:' ? 443 : 80));
  const nextPort = String(res.data?.port || currentPort);
  if (nextPort !== currentPort) {
    await new Promise((r) => setTimeout(r, 1000));
    window.location.href = `${window.location.protocol}//${window.location.hostname}:${nextPort}${window.location.pathname}${window.location.search}`;
    return;
  }
  const ready = await waitForNewServer(res.data?.bootId);
  if (ready) {
    window.location.reload();
    return;
  }
  btnRestartServer.disabled = false;
  btnStopServer.disabled = false;
  btnRestartServer.textContent = origLabel;
  statusHeadline.textContent = 'Serveur injoignable';
  statusSubline.textContent = 'Le redémarrage a pris trop de temps. Recharge la page ou relance Auto-Improve Master.bat.';
});

btnRefresh.addEventListener('click', () => {
  withButtonLoading(btnRefresh, 'Actualisation…', () => Promise.all([
    refreshStatus({ force: true }),
    loadModels(true),
    refreshClaudeUsage(true),
    refreshAgyUsage(true),
    refreshCodexUsage(true),
  ]));
});

window.aimTheme.bindButton(btnTheme);

for (const menu of document.querySelectorAll('.top-menu')) {
  document.addEventListener('click', (event) => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false;
      menu.querySelector('.top-menu-trigger').focus();
    }
  });
  menu.addEventListener('click', (event) => {
    const item = event.target.closest('.top-menu-item');
    if (item && item.id !== 'btn-theme') menu.open = false;
  });
}

$('btn-show-run').addEventListener('click', () => {
  if (isRunning || queue.length) setRunView('live');
  $('run-panel').scrollIntoView({ block: 'nearest' });
});

btnAutoscroll.addEventListener('click', () => {
  autoScroll = !autoScroll;
  btnAutoscroll.setAttribute('aria-pressed', String(autoScroll));
  if (autoScroll) logOutput.scrollTop = logOutput.scrollHeight;
});

btnAllLogs.addEventListener('click', () => {
  selectedStepId = null;
  renderSteps();
  renderLog();
});

let copyResetTimer = null;
btnCopyLogs.addEventListener('click', async () => {
  const text = getCurrentLogText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    btnCopyLogs.textContent = 'Copié !';
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => { btnCopyLogs.textContent = 'Copier'; }, 1500);
  } catch {
    // ignore clipboard failures
  }
});

btnDownloadLogs.addEventListener('click', () => {
  const text = getCurrentLogText();
  if (!text) return;
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `auto-improve-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
  a.click();
  URL.revokeObjectURL(url);
});

function renderTasksModal() {
  const project = projectsData.find((p) => p.id === modalProjectId);
  if (!project) return;
  const q = tasksFilter.value.trim().toLowerCase();
  const filtered = (project.tasks || []).filter((t) => {
    if (!q) return true;
    return (
      t.id.toLowerCase().includes(q)
      || t.area.toLowerCase().includes(q)
      || t.title.toLowerCase().includes(q)
      || t.focus.toLowerCase().includes(q)
    );
  });

  tasksModalTitle.textContent = `Sous-agents — ${project.name}`;
  tasksModalSubtitle.textContent = `${filtered.length} / ${project.tasksCount} sous-agent(s) affiché(s)`;

  if (filtered.length === 0) {
    tasksModalBody.innerHTML = '<p class="empty">Aucun sous-agent ne correspond à ce filtre.</p>';
    return;
  }

  tasksModalBody.innerHTML = filtered
    .map((t) => {
      const kind = [
        t.isNext ? 'Prochain' : '',
        t.scope === 'report' ? 'Audit en lecture seule' : 'Correction',
        t.sensitive ? 'Sensible' : '',
        t.skipReason ? 'Sans objet ici' : '',
      ].filter(Boolean).join(', ');
      const lastInfo = t.skipReason
        ? `Ignoré pour ce projet : ${esc(t.skipReason)}`
        : t.lastRun
        ? `Dernier passage : ${esc(t.lastRun.outcome)} (${esc(t.lastRun.date.slice(0, 10))})${t.lastRun.detail ? ` — ${esc(t.lastRun.detail)}` : ''}`
        : 'Jamais exécuté';
      const total = (project.tasks || []).length;

      return `<article class="card ${t.isNext ? 'is-next' : ''}">
        <div class="card-line"><strong>${t.index}. ${esc(t.title)}</strong><span class="muted">${esc(t.area)} · ${kind}</span></div>
        <p>${esc(t.focus)}</p>
        <div class="card-line">
          <span class="muted">${lastInfo}<br>${fmtYield(t.yield)}</span>
          <div class="card-actions">
            <button type="button" class="btn btn-sm" data-move-subagent="${esc(t.id)}" data-dir="up" title="Monter" aria-label="Monter" ${isRunning || t.index === 1 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-sm" data-move-subagent="${esc(t.id)}" data-dir="down" title="Descendre" aria-label="Descendre" ${isRunning || t.index === total ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-sm" data-edit-subagent="${esc(t.id)}" ${isRunning ? 'disabled' : ''}>Modifier</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-subagent="${esc(t.id)}" ${isRunning || total <= 1 ? 'disabled' : ''}>Supprimer</button>
            <button type="button" class="btn btn-primary btn-sm" data-run-task="${esc(t.id)}" ${isRunning ? 'disabled' : ''}>Exécuter ce sous-agent</button>
          </div>
        </div>
      </article>`;
    })
    .join('');

  tasksModalBody.querySelectorAll('[data-run-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dryRun = dryRunInput.checked;
      startSingleRun({ projects: [project.id], specificTask: btn.dataset.runTask, dryRun }, tasksModal, btn);
    });
  });

  tasksModalBody.querySelectorAll('[data-edit-subagent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const subagent = (project.tasks || []).find((t) => t.id === btn.dataset.editSubagent);
      if (subagent) openSubagentEditor({ mode: 'edit', subagent });
    });
  });

  tasksModalBody.querySelectorAll('[data-move-subagent]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      let ok = false;
      try {
        ok = await postSubagentAction('/api/subagents/move', {
          projectId: project.id,
          id: btn.dataset.moveSubagent,
          direction: btn.dataset.dir,
        });
      } finally {
        if (!ok) btn.disabled = false;
      }
    });
  });

  tasksModalBody.querySelectorAll('[data-del-subagent]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const subagent = (project.tasks || []).find((t) => t.id === btn.dataset.delSubagent);
      if (!subagent) return;
      if (!window.confirm(`Supprimer le sous-agent « ${subagent.title} » ?`)) return;
      await withButtonLoading(btn, 'Suppression…', async () => {
        await postSubagentAction('/api/subagents/delete', { projectId: project.id, id: subagent.id });
      });
    });
  });
}

function closeSubagentEditor() {
  editingSubagentId = null;
  subagentEditor.hidden = true;
  subagentAiBox.hidden = true;
  subagentForm.reset();
  subagentAiDesc.value = '';
  subagentAiStatus.textContent = '';
  subagentFormError.textContent = '';
}

function openSubagentEditor({ mode, subagent = null } = {}) {
  editingSubagentId = mode === 'edit' && subagent ? subagent.id : null;
  subagentFormError.textContent = '';
  subagentAiStatus.textContent = '';
  subagentAiBox.hidden = mode !== 'ai';
  subagentEditor.hidden = false;
  if (subagent) {
    saTitle.value = subagent.title || '';
    saArea.value = subagent.area || '';
    saId.value = subagent.id || '';
    saScope.value = subagent.scope === 'report' ? 'report' : 'fix';
    saFocus.value = subagent.focus || '';
    saSensitive.checked = Boolean(subagent.sensitive);
  } else {
    subagentForm.reset();
    saScope.value = 'fix';
  }
  if (mode === 'ai') subagentAiDesc.focus();
  else saTitle.focus();
}

async function postSubagentAction(endpoint, payload) {
  subagentFormError.textContent = '';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...adminTokenHeader() },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    subagentFormError.textContent = data.error || 'Erreur lors de l’opération.';
    return false;
  }
  await refreshStatus();
  renderTasksModal();
  return true;
}

btnSubagentNew.addEventListener('click', () => {
  if (isRunning) return;
  openSubagentEditor({ mode: 'manual' });
});

btnSubagentAi.addEventListener('click', () => {
  if (isRunning) return;
  openSubagentEditor({ mode: 'ai' });
});

btnSubagentCancel.addEventListener('click', closeSubagentEditor);

btnSubagentGenerate.addEventListener('click', async () => {
  const description = subagentAiDesc.value.trim();
  if (!description) {
    subagentAiStatus.textContent = 'Décris d’abord ce que tu veux améliorer.';
    subagentAiDesc.focus();
    return;
  }
  const activePool = POOLS.find((p) => p.key === pool) || POOLS[0];
  const model = modelByPool[activePool.key] || availableModels.defaults[activePool.provider];
  btnSubagentGenerate.disabled = true;
  subagentAiStatus.textContent = `Génération avec ${activePool.name} en cours…`;
  subagentFormError.textContent = '';
  try {
    const res = await fetch('/api/subagents/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminTokenHeader() },
      body: JSON.stringify({
        projectId: modalProjectId,
        description,
        provider: activePool.provider,
        model,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      subagentAiStatus.textContent = data.error || 'Échec de la génération.';
      return;
    }
    const s = data.subagent;
    saTitle.value = s.title || '';
    saArea.value = s.area || '';
    saId.value = s.id || '';
    saScope.value = s.scope === 'report' ? 'report' : 'fix';
    saFocus.value = s.focus || '';
    saSensitive.checked = Boolean(s.sensitive);
    subagentAiStatus.textContent = 'Proposition prête : relis les champs puis clique sur Enregistrer.';
    saTitle.focus();
  } catch (err) {
    subagentAiStatus.textContent = err.message || 'Erreur réseau.';
  } finally {
    btnSubagentGenerate.disabled = false;
  }
});

subagentForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!modalProjectId || btnSubagentSave.disabled) return;
  await withButtonLoading(btnSubagentSave, 'Enregistrement…', async () => {
    const subagent = {
      id: saId.value.trim(),
      area: saArea.value.trim(),
      title: saTitle.value.trim(),
      scope: saScope.value === 'report' ? 'report' : 'fix',
      sensitive: saSensitive.checked,
      focus: saFocus.value.trim(),
    };
    const ok = editingSubagentId
      ? await postSubagentAction('/api/subagents/update', { projectId: modalProjectId, id: editingSubagentId, subagent })
      : await postSubagentAction('/api/subagents/add', { projectId: modalProjectId, subagent });
    if (ok) closeSubagentEditor();
  });
});

function fmtYield(y) {
  if (!y?.runs) return 'Rendement : pas encore mesuré';
  const tokens = y.tokens ? ` · ${fmtTokens(y.tokens)} tokens` : '';
  return `Rendement : ${y.commits} commit${y.commits > 1 ? 's' : ''} sur ${y.runs} passage${y.runs > 1 ? 's' : ''}${tokens}`;
}

function openTasksModal(projectId) {
  modalProjectId = projectId;
  tasksFilter.value = '';
  closeSubagentEditor();
  renderTasksModal();
  tasksModal.showModal();
  tasksFilter.focus();
}

tasksFilter.addEventListener('input', renderTasksModal);
tasksModalClose.addEventListener('click', () => tasksModal.close());
tasksModal.addEventListener('click', (e) => {
  if (e.target === tasksModal) tasksModal.close();
});

async function openHistoryModal() {
  historyModalError.textContent = '';
  historyModalBody.innerHTML = '<p class="muted">Chargement de l’historique…</p>';
  historyModal.showModal();
  const ok = await refreshRecent();
  if (!ok) {
    historyModalBody.innerHTML = '<p class="empty">Impossible de charger l’historique (serveur injoignable).</p>';
    return;
  }

  historyModalBody.innerHTML = recentRuns.length === 0
    ? '<p class="empty">Aucun cycle enregistré pour le moment.</p>'
    : recentRuns.map((r) => `<article class="card">
        <div class="card-line">
          <strong>${esc(new Date(r.finishedAt).toLocaleString('fr-FR'))} · ${esc(r.projects.join(', '))}</strong>
          <button type="button" class="btn btn-sm" data-load-run="${esc(r.id)}" ${isRunning ? 'disabled' : ''}>Revoir</button>
        </div>
        <span class="muted">${r.stepsCount} étape(s), ${typeof r.achievedCount === 'number' ? `${r.achievedCount} objectif(s) atteint(s), ${r.notAchievedCount} non atteint(s)` : `${r.commitsCount} succès, ${r.failedCount} échec(s)`}, ${fmtDuration(r.durationMs) || '0s'}</span>
        <div class="card-line muted">${tokenSummary(r.tokenUsageByModel)}</div>
      </article>`).join('');
}

historyModalBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-load-run]');
  if (btn) loadRun(btn.dataset.loadRun, btn);
});

btnHistory.addEventListener('click', openHistoryModal);
historyModalClose.addEventListener('click', () => historyModal.close());
historyModal.addEventListener('click', (e) => {
  if (e.target === historyModal) historyModal.close();
});

function connectEvents() {
  eventSource?.close();
  const es = new EventSource('/api/events');
  eventSource = es;

  es.addEventListener('open', () => {
    sseStatus.hidden = true;
  });

  es.addEventListener('error', () => {
    sseStatus.hidden = false;
  });

  es.addEventListener('init', (e) => {
    const data = JSON.parse(e.data);
    sseStatus.hidden = true;
    queue = data.queue || [];
    logsByStep = data.logsByStep || {};
    tokenUsageByModel = data.tokenUsageByModel || {};
    waiting = data.waiting || null;
    stopReason = data.stopReason || null;
    runStartedAt = data.startedAt ? Date.parse(data.startedAt) : null;
    shutdownInput.checked = Boolean(data.shutdownOnFinish);
    shutdownPending = Boolean(data.shutdownPending);
    shutdownNotice = data.shutdownNotice || null;
    setRunningUi(Boolean(data.running));
    if (queue.length && typeof setRunView === 'function') setRunView('live');
    renderSteps();
    renderLog();
    renderTokenUsage();
    if (data.appConfig) {
      window.dispatchEvent(new CustomEvent('aim:config', { detail: data.appConfig }));
      updateBulkGit();
    }
    loadModelResults();
  });

  es.addEventListener('queue', (e) => {
    const data = JSON.parse(e.data);
    viewingRunId = null;
    queue = data.queue || [];
    logsByStep = {};
    tokenUsageByModel = {};
    selectedStepId = null;
    waiting = null;
    stopReason = null;
    shutdownNotice = null;
    shutdownPending = false;
    runStartedAt = Date.now();
    setRunningUi(true);
    setRunView('live');
    btnStop.disabled = false;
    btnKill.disabled = false;
    renderSteps();
    renderLog();
    renderTokenUsage();
  });

  es.addEventListener('steps', (e) => {
    queue = JSON.parse(e.data).queue || queue;
    updateBanner();
    renderSteps();
  });

  es.addEventListener('waiting', (e) => {
    waiting = JSON.parse(e.data).waiting;
    updateBanner();
  });

  es.addEventListener('pilot', (e) => {
    const data = JSON.parse(e.data);
    pilotState = { ...pilotState, mode: data.mode, offer: data.offer };
    renderPilot();
  });

  es.addEventListener('config_updated', (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.values) {
        window.dispatchEvent(new CustomEvent('aim:config', { detail: data.values }));
        updateBulkGit();
      }
      if (data.deploymentChanged) refreshStatus();
    } catch { /* ignore */ }
  });

  es.addEventListener('token_usage', (e) => {
    const data = JSON.parse(e.data);
    tokenUsageByModel = data.tokenUsageByModel || {};
    renderTokenUsage();
  });

  es.addEventListener('step_start', (e) => {
    const data = JSON.parse(e.data);
    const idx = data.step?.id ? queue.findIndex((s) => s.id === data.step.id) : -1;
    queue[idx >= 0 ? idx : data.index] = data.step;
    updateBanner();
    renderSteps();
    renderLog();
  });

  es.addEventListener('log', (e) => {
    const data = JSON.parse(e.data);
    const step = queue.find((s) => s.id === data.stepId);
    const log = (logsByStep[data.stepId] || '') + data.text;
    logsByStep[data.stepId] = log.length > 550_000 ? `[... tronqué ...]\n${log.slice(-500_000)}` : log;
    const issue = Number(data.text.match(/^=== .*: issue #(\d+) ===/m)?.[1]);
    if (step && issue && !stepIssueNumber({ ...step, id: null })) {
      step.issueNumber = issue;
      renderSteps();
    }
    if (!selectedStepId || data.stepId === selectedStepId) scheduleRenderLog();
  });

  es.addEventListener('step_issue', (e) => {
    const { stepId, issueNumber, issueUrl } = JSON.parse(e.data);
    const step = queue.find((s) => s.id === stepId);
    if (!step) return;
    Object.assign(step, { issueNumber, issueUrl });
    renderSteps();
    if (stepId === selectedStepId) scheduleRenderLog();
  });

  es.addEventListener('step_end', (e) => {
    const data = JSON.parse(e.data);
    const idx = data.step?.id ? queue.findIndex((s) => s.id === data.step.id) : -1;
    queue[idx >= 0 ? idx : data.index] = data.step;
    updateBanner();
    renderSteps();
    renderLog();
    // Une étape de la vitrine peut concerner un projet qui n’est pas dans AIM.
    if (projectsData.some((p) => p.id === data.step?.projectId)) refreshStatus({ projectId: data.step.projectId });
    else refreshStatus();
    if (typeof refreshEngineUsages === 'function') refreshEngineUsages([data.step?.provider, data.step?.review], true);
  });

  es.addEventListener('run_end', (e) => {
    waiting = null;
    stopReason = JSON.parse(e.data).stopReason || null;
    setRunningUi(false);
    setRunView(runPanel.dataset.view);
    btnStop.disabled = false;
    btnKill.disabled = false;
    refreshStatus();
    const usedEngines = queue.flatMap((s) => [s.provider, s.review]).filter(Boolean);
    if (usedEngines.length) refreshEngineUsages(usedEngines, true);
    refreshRecent();
    loadModelResults();
    document.dispatchEvent(new CustomEvent('aim:run-end', { detail: JSON.parse(e.data) }));
  });

  es.addEventListener('shutdown_changed', (e) => {
    const data = JSON.parse(e.data);
    shutdownInput.checked = Boolean(data.enabled);
  });

  es.addEventListener('shutdown_status', (e) => {
    const data = JSON.parse(e.data);
    shutdownPending = Boolean(data.triggered);
    shutdownNotice = data.message || null;
    updateBanner();
  });
}

async function checkToolUpdates(force = false, showIfUpToDate = false) {
  if (btnToolUpdate) btnToolUpdate.disabled = true;
  try {
    const res = await fetch(`/api/tool-update${force ? '?force=1' : ''}`);
    const data = await res.json().catch(() => ({}));
    renderUpdateBanner(data, { showIfUpToDate });
  } catch {
    if (showIfUpToDate) {
      renderUpdateBanner({ error: 'Impossible de vérifier les mises à jour.' }, { showIfUpToDate: true });
    }
  } finally {
    if (btnToolUpdate) btnToolUpdate.disabled = false;
  }
}

function renderUpdateBanner(data, { showIfUpToDate = false } = {}) {
  if (!toolUpdateBanner) return;
  if (btnToolUpdate) {
    const hasUpdate = Boolean(data?.supported && data.behind > 0);
    btnToolUpdate.classList.toggle('btn-update-ready', hasUpdate);
    btnToolUpdate.textContent = hasUpdate ? `Mise à jour (${data.behind})` : 'Mises à jour';
  }

  if (data?.supported && data.behind > 0) {
    toolUpdateBanner.hidden = false;
    updateBannerTitle.textContent = `Mise à jour disponible sur GitHub (${data.behind} commit${data.behind > 1 ? 's' : ''})`;
    const preview = (data.commits || []).slice(0, 3).join(' · ');
    updateBannerDetail.textContent = `${data.localSha} → ${data.remoteSha}${preview ? ` — ${preview}` : ''}`;
    updateBannerActions.innerHTML = `
      <button type="button" class="btn btn-primary btn-sm" id="btn-apply-tool-update" ${isRunning ? 'disabled' : ''}>Mettre à jour</button>
      <button type="button" class="btn btn-sm" id="btn-dismiss-update">Plus tard</button>
    `;
    $('btn-apply-tool-update')?.addEventListener('click', applyToolUpdateNow);
    $('btn-dismiss-update')?.addEventListener('click', () => { toolUpdateBanner.hidden = true; });
    return;
  }

  if (!showIfUpToDate) {
    toolUpdateBanner.hidden = true;
    return;
  }

  toolUpdateBanner.hidden = false;
  if (data?.error) {
    updateBannerTitle.textContent = 'Vérification des mises à jour impossible';
    updateBannerDetail.textContent = data.error;
  } else if (data && !data.supported) {
    updateBannerTitle.textContent = 'Mise à jour automatique indisponible';
    updateBannerDetail.textContent = data.reason || '';
  } else {
    updateBannerTitle.textContent = 'Auto-Improve Master est à jour';
    updateBannerDetail.textContent = data?.localSha ? `Version locale : ${data.localSha}` : '';
  }
  updateBannerActions.innerHTML = '<button type="button" class="btn btn-sm" id="btn-dismiss-update">Fermer</button>';
  $('btn-dismiss-update')?.addEventListener('click', () => { toolUpdateBanner.hidden = true; });
}

async function applyToolUpdateNow() {
  const btn = $('btn-apply-tool-update');
  if (btn) btn.disabled = true;
  updateBannerTitle.textContent = 'Téléchargement de la mise à jour…';
  updateBannerDetail.textContent = '';
  try {
    const res = await fetch('/api/tool-update/apply', { method: 'POST', headers: { 'Content-Type': 'application/json', ...adminTokenHeader() }, body: '{}' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      updateBannerTitle.textContent = 'Échec de la mise à jour';
      updateBannerDetail.textContent = data.error || 'Erreur inconnue.';
      if (btn) btn.disabled = false;
      return;
    }

    if (btnToolUpdate) {
      btnToolUpdate.classList.remove('btn-update-ready');
      btnToolUpdate.textContent = 'Mises à jour';
    }

    updateBannerTitle.textContent = `Outil mis à jour (${data.localSha || ''})`;
    updateBannerDetail.textContent = data.outdatedRunners
      ? 'Des projets ont un script run.mjs à synchroniser, et le serveur doit redémarrer.'
      : 'Redémarre le serveur pour charger la nouvelle version.';
    updateBannerActions.innerHTML = `
      ${data.outdatedRunners ? '<button type="button" class="btn btn-sm" id="btn-sync-runners">Synchroniser les scripts des projets</button>' : ''}
      <button type="button" class="btn btn-primary btn-sm" id="btn-restart-tool">Redémarrer maintenant</button>
      <button type="button" class="btn btn-sm" id="btn-dismiss-update">Plus tard</button>
    `;
    $('btn-sync-runners')?.addEventListener('click', async (e) => {
      const syncBtn = e.currentTarget;
      if (syncBtn.disabled) return;
      const prevText = syncBtn.textContent;
      syncBtn.disabled = true;
      syncBtn.textContent = 'Synchronisation…';
      try {
        const sr = await fetch('/api/tool-update/sync-runners', { method: 'POST', headers: { 'Content-Type': 'application/json', ...adminTokenHeader() }, body: '{}' });
        if (sr.ok) {
          syncBtn.textContent = 'Scripts synchronisés ✓';
          updateBannerDetail.textContent = 'Redémarre le serveur pour charger la nouvelle version.';
        } else {
          syncBtn.disabled = false;
          syncBtn.textContent = prevText;
          updateBannerDetail.textContent = 'Erreur lors de la synchronisation des scripts.';
        }
      } catch {
        syncBtn.disabled = false;
        syncBtn.textContent = prevText;
        updateBannerDetail.textContent = 'Erreur réseau lors de la synchronisation des scripts.';
      }
    });
    $('btn-restart-tool')?.addEventListener('click', restartToolServer);
    $('btn-dismiss-update')?.addEventListener('click', () => { toolUpdateBanner.hidden = true; });
  } catch (err) {
    updateBannerTitle.textContent = 'Échec de la mise à jour';
    updateBannerDetail.textContent = err.message || 'Erreur réseau.';
    if (btn) btn.disabled = false;
  }
}

async function restartToolServer() {
  updateBannerTitle.textContent = 'Redémarrage du serveur en cours…';
  updateBannerDetail.textContent = 'La page va se recharger automatiquement.';
  updateBannerActions.innerHTML = '';
  try {
    await fetch('/api/tool-update/restart', { method: 'POST', headers: { 'Content-Type': 'application/json', ...adminTokenHeader() }, body: '{}' });
  } catch {
    // Le serveur peut couper la connexion en redémarrant.
  }
  const deadline = Date.now() + 12_000;
  const poll = async () => {
    try {
      const r = await fetch('/api/status');
      if (r.ok) {
        window.location.reload();
        return;
      }
    } catch {
      // Pas encore prêt.
    }
    if (Date.now() < deadline) {
      setTimeout(poll, 500);
    } else {
      updateBannerTitle.textContent = 'Redémarrage manuel requis';
      updateBannerDetail.textContent = 'Relance Auto-Improve Master depuis ton terminal ou Auto-Improve Master.bat, puis recharge cette page.';
    }
  };
  setTimeout(poll, 700);
}

if (btnToolUpdate) {
  btnToolUpdate.addEventListener('click', () => checkToolUpdates(true, true));
}

renderPools();
renderPicker();
renderSteps();
refreshStatus({ fast: true }).then(() => refreshStatus());
refreshRecent();
refreshClaudeUsage();
refreshAgyUsage();
refreshCodexUsage();
refreshGrokUsage();
loadModels();
let autoUpdatesEnabled;
let runModeDefaultApplied = false;
window.applyRunConfig = (values) => {
  document.body.classList.toggle('hide-cure', values['features.cure'] === false);
  document.body.classList.toggle('hide-bilan', values['features.bilanAim'] === false);
  for (const [mode, key] of [['entretien', 'content.modeEntretien'], ['cure', 'content.modeCure'], ['issues', 'content.modeIssues']]) {
    if (values[key]) document.querySelector(`[data-run-mode="${mode}"] [data-mode-label]`).textContent = values[key];
  }
  if (!runModeDefaultApplied) {
    runModeDefaultApplied = true;
    if (prefs.mode === undefined) setRunMode(values['behavior.defaultRunMode']);
    if (prefs.cureCorrections === undefined && values['behavior.cureCorrections']) cureInput.value = values['behavior.cureCorrections'];
    if (prefs.cureReprise === undefined) cureResumeInput.checked = values['features.cureReprise'] === true;
  }
  openItemsByDefault = values['features.expandOpenItems'] === true;
  modelsShown = values['appearance.modelsShown'] ?? 4;
  launchLabel = values['content.launchButtonLabel'] || 'Lancer le cycle';
  if (values['features.cure'] === false && runMode === 'cure') setRunMode('entretien');
  const allowed = values['behavior.enabledProviders'];
  allowedPools = Array.isArray(allowed) ? POOLS.filter((p) => allowed.includes(p.provider)) : POOLS;
  if (allowedPools.length && !allowedPools.some((p) => p.key === pool)) pool = allowedPools[0].key;
  reviewDefaults = { provider: values['behavior.defaultReviewProvider'], model: values['behavior.defaultReviewModel'] };
  window.__reviewModelLabel = values['content.reviewModelLabel'] || 'Modèle de contre-expertise';
  $('review-model-label').textContent = window.__reviewModelLabel;
  renderPools();
  renderPicker();
  applyPlanConfig(values);
  window.applyPaletteConfig?.(values);
  renderProjects();
  renderSteps();
  const enabled = values['features.autoCheckUpdates'] !== false;
  if (enabled && !autoUpdatesEnabled) checkToolUpdates(false, false);
  autoUpdatesEnabled = enabled;
};
setInterval(renderUsage, 30_000);
setInterval(() => {
  refreshClaudeUsage();
  refreshAgyUsage();
  refreshCodexUsage();
}, 120_000);
connectEvents();
