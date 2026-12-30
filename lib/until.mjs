// Passes en boucle : jusqu'à une date, ou jusqu'à épuisement d'un quota. Les tours s'ajoutent au fil du cycle.
import { DEFAULT_MODELS } from './agy-usage.mjs';
import { LIMIT_RE, PROVIDER_LABELS, quotaView, stoppedByQuota } from './pilot.mjs';
import { buildQueue, resumeArgs } from './queue.mjs';

const MAX_AHEAD_MS = 8 * 24 * 3600_000;
const RESET_MARGIN_MS = 60_000; // le compteur met un instant à suivre la remise à zéro
const STALE_DELAY_MS = 5 * 60_000; // remise à zéro passée mais compteur encore à bout
const UNKNOWN_DELAY_MS = 15 * 60_000; // heure de remise à zéro inconnue
const WINDOW_NAMES = { '5h': 'de 5 heures', '7d': 'hebdomadaire' };

/** Condition d'arrêt demandée : null (nombre fixe de passes), { until } ou { error }. */
export function parseUntil(raw, nowMs = Date.now()) {
  if (!raw || raw.type === 'count') return null;
  if (raw.type === 'time') {
    const at = Date.parse(raw.at);
    if (!(at > nowMs)) return { error: 'Choisis une date et une heure à venir.' };
    if (at - nowMs > MAX_AHEAD_MS) return { error: 'La date de fin est limitée à 8 jours.' };
    return { until: { type: 'time', at } };
  }
  if ((raw.type === 'quota' || raw.type === 'pace') && Object.hasOwn(WINDOW_NAMES, raw.window)) {
    return { until: { type: raw.type, window: raw.window } };
  }
  return { error: 'Condition d’arrêt inconnue.' };
}

/** Vrai pour les boucles pilotées par un quota (« quota » ou « pace »). */
function isQuotaLoopType(type) {
  return type === 'quota' || type === 'pace';
}

/** Moteurs qu'une étape consomme : l'auteur et, le cas échéant, le relecteur. */
function enginesOf(step) {
  const list = [{ provider: step.provider, model: step.model }];
  if (step.review) list.push({ provider: step.review, model: step.reviewModel ?? DEFAULT_MODELS[step.review] });
  return list;
}

/** Les boucles sur quota ne peuvent être suivies que si le compteur visé est lisible. */
export function checkReadable(until, steps, usages) {
  if (!isQuotaLoopType(until.type)) return null;
  for (const { provider, model } of steps.flatMap(enginesOf)) {
    const view = quotaView(usages[provider], provider, model);
    const target = until.window === '5h' ? view?.five : view?.seven;
    if (!target) {
      return `Quota ${WINDOW_NAMES[until.window]} illisible pour ${PROVIDER_LABELS[provider]} : impossible de savoir quand s’arrêter.`;
    }
    if (until.type === 'pace' && (typeof target.left !== 'number' || typeof target.timeLeft !== 'number')) {
      return `Temps restant ${WINDOW_NAMES[until.window]} illisible pour ${PROVIDER_LABELS[provider]} : impossible de comparer les tokens au temps restant.`;
    }
  }
  return null;
}

export class UntilRun {
  constructor(until, params, projects) {
    this.until = until;
    this.params = params;
    this.projects = projects;
    this.round = 0;
    this.pools = new Map(); // par réserve de quota : { done, blockedUntil, targetReset }
    this.held = []; // reprises et revues de PR qui attendent leur moteur
    this.ran = false;
    this.progress = false;
    this.lastDone = '';
    this.passCounts = params.balancePasses && params.passCounts && typeof params.passCounts === 'object'
      ? Object.fromEntries(projects.map((p) => {
        const n = Number(params.passCounts[p.id]);
        return [p.id, Number.isFinite(n) && n > 0 ? Math.floor(n) : 0];
      }))
      : null;
  }

  /** Étapes du tour n : une passe par projet (ou uniquement les moins avancés si balancePasses), les issues, et les PR au premier tour seulement. */
  buildRound(n) {
    const { params } = this;
    const perProject = Object.fromEntries(Object.entries(params.perProject || {}).map(([id, ov]) => [id, {
      ...ov,
      ...(ov.catalogIterations !== undefined && { catalogIterations: Number(ov.catalogIterations) > 0 ? 1 : 0 }),
      ...(n > 1 && { runPrs: false }),
    }]));
    let roundBalance = {};
    if (this.passCounts) {
      const selected = (Array.isArray(params.projects) ? params.projects : [])
        .filter((id) => this.projects.some((p) => p.id === id) && perProject[id]?.catalogIterations !== 0);
      if (selected.length > 0) {
        const minCount = Math.min(...selected.map((id) => this.passCounts[id] ?? 0));
        const winners = new Set(selected.filter((id) => (this.passCounts[id] ?? 0) === minCount));
        for (const id of selected) {
          perProject[id] = { ...(perProject[id] || {}), catalogIterations: winners.has(id) ? 1 : 0 };
        }
        roundBalance = { balancePasses: true, passCounts: { ...this.passCounts } };
      }
    }
    // La répartition tourne d'un cran par tour, sinon chaque projet garderait toujours le même moteur.
    const engines = Array.isArray(params.engines) && params.engines.length
      ? params.engines.map((_, i) => params.engines[(i + n - 1) % params.engines.length])
      : undefined;
    const queue = buildQueue({
      ...params,
      ...roundBalance,
      engines,
      perProject,
      catalogIterations: 1,
      runPrs: n === 1 && params.runPrs,
    }, this.projects);
    if (this.passCounts) {
      for (const step of queue) {
        if (step.kind === 'catalog' && Object.hasOwn(this.passCounts, step.projectId)) {
          this.passCounts[step.projectId] += 1;
        }
      }
    }
    return queue.map((s) => ({
      ...s,
      id: `t${n}-${s.id}`,
      round: n,
      label: s.kind === 'catalog' ? `Catalogue (tour ${n})` : `${s.label} · tour ${n}`,
    }));
  }

  start() {
    this.round = 1;
    return this.buildRound(1);
  }

  pool(provider, model) {
    const key = provider === 'agy' && /^(claude|gpt)/i.test(model || '') ? 'agy:third' : provider;
    if (!this.pools.has(key)) this.pools.set(key, { done: '', blockedUntil: 0, targetReset: 0 });
    return this.pools.get(key);
  }

  /** Que faire d'un moteur à bout : l'abandonner, ou l'attendre. */
  exhaust(pool, provider, weekly, resetMs, nowMs) {
    const name = `${PROVIDER_LABELS[provider]} : quota ${weekly ? 'hebdomadaire' : 'de 5 heures'} épuisé`;
    const { type, window, at } = this.until;
    const final = isQuotaLoopType(type) ? (window === '5h' || weekly) : resetMs >= at;
    if (final) {
      pool.done = name;
      return;
    }
    pool.blockedUntil = !resetMs ? nowMs + UNKNOWN_DELAY_MS
      : Math.max(resetMs + RESET_MARGIN_MS, nowMs + (resetMs <= nowMs ? STALE_DELAY_MS : 0));
  }

  engineState({ provider, model }, usages, nowMs) {
    const pool = this.pool(provider, model);
    const view = quotaView(usages[provider], provider, model);
    if (!pool.done && isQuotaLoopType(this.until.type)) {
      const target = this.until.window === '5h' ? view?.five : view?.seven;
      pool.targetReset ||= Date.parse(target?.resetsAt) || 0;
      // Passé la remise à zéro, on entamerait la fenêtre suivante : le cycle ne finirait jamais.
      if (pool.targetReset && nowMs >= pool.targetReset) {
        pool.done = `${PROVIDER_LABELS[provider]} : fenêtre ${WINDOW_NAMES[this.until.window]} remise à zéro`;
      } else if (
        this.until.type === 'pace'
        && target
        && typeof target.left === 'number'
        && typeof target.timeLeft === 'number'
        && target.left <= target.timeLeft
      ) {
        pool.done = `${PROVIDER_LABELS[provider]} : tokens restants (${target.left} %) ≤ temps restant (${target.timeLeft} %) sur la fenêtre ${WINDOW_NAMES[this.until.window]}`;
      }
    }
    if (!pool.done && pool.blockedUntil <= nowMs && view) {
      const empty = [view.five, view.seven].filter((w) => w && w.left <= 0);
      if (empty.length) {
        const resets = empty.map((w) => Date.parse(w.resetsAt) || 0);
        this.exhaust(pool, provider, view.seven?.left <= 0, Math.max(...resets), nowMs);
      }
    }
    if (pool.done) return { state: 'done', reason: pool.done };
    if (pool.blockedUntil > nowMs) return { state: 'wait', at: pool.blockedUntil, provider };
    return { state: 'ready' };
  }

  stepState(step, usages, nowMs) {
    const states = enginesOf(step).map((e) => this.engineState(e, usages, nowMs));
    const done = states.find((s) => s.state === 'done');
    if (done) {
      this.lastDone = done.reason;
      return done;
    }
    const waits = states.filter((s) => s.state === 'wait').sort((a, b) => b.at - a.at);
    return waits[0] || states[0];
  }

  /**
   * Avant de lancer l'étape `index` : écarte les étapes dont le moteur est à bout et ajoute un tour au besoin.
   * Modifie `queue` à partir de `index` et retourne { action: 'run' | 'wait' | 'end', at?, reason? }.
   */
  prepare(queue, index, usages, nowMs = Date.now()) {
    const end = (reason) => {
      queue.splice(index);
      return { action: 'end', reason };
    };
    if (this.until.type === 'time' && nowMs >= this.until.at) return end('Heure de fin atteinte');

    const keep = [];
    for (const step of queue.slice(index)) {
      const { state } = this.stepState(step, usages, nowMs);
      if (state === 'ready') keep.push(step);
      else if (state === 'wait' && (step.kind === 'prs' || step.kind === 'retry')) this.held.push(step);
    }

    if (keep.length === 0) {
      // Sans ce garde-fou, des étapes qui échouent d'emblée (dépôt modifié…) tourneraient en boucle.
      if (this.ran && !this.progress) return end('Le dernier tour n’a consommé aucun token : arrêt pour ne pas boucler à vide');
      const next = this.buildRound(this.round + 1);
      const candidates = [...this.held, ...next];
      const states = candidates.map((s) => this.stepState(s, usages, nowMs));
      keep.push(...candidates.filter((_, i) => states[i].state === 'ready'));
      if (keep.length === 0) {
        const wait = states.filter((s) => s.state === 'wait').sort((a, b) => a.at - b.at)[0];
        if (!wait) return end(this.lastDone || 'Plus rien à faire');
        if (this.until.type === 'time' && wait.at >= this.until.at) return end('Aucun quota de retour avant l’heure de fin');
        queue.splice(index);
        this.ran = false;
        return { action: 'wait', at: wait.at, reason: `Quota ${PROVIDER_LABELS[wait.provider]} épuisé` };
      }
      this.held = this.held.filter((s) => !keep.includes(s));
      if (keep.some((s) => next.includes(s))) this.round += 1;
      this.progress = false;
    }

    queue.splice(index, queue.length - index, ...keep);
    this.ran = true;
    return { action: 'run' };
  }

  /** Après une étape : note la consommation et met de côté une tâche coupée par le quota. */
  afterStep(step, usages, logText = '', nowMs = Date.now()) {
    if (step.tokenUsage) this.progress = true;
    if (step.status !== 'failed') return;
    let cut = false;
    for (const { provider, model } of enginesOf(step)) {
      const view = quotaView(usages[provider], provider, model);
      const byCounter = stoppedByQuota(usages[provider], provider, model, logText);
      if (!byCounter && !(!view && LIMIT_RE.test(logText.slice(-3000)))) continue;
      const weekly = view?.seven?.left <= 5;
      const reset = Date.parse((weekly ? view.seven : view?.five)?.resetsAt) || 0;
      this.exhaust(this.pool(provider, model), provider, weekly, reset, nowMs);
      cut = true;
    }
    if (!cut) return;
    this.progress = true;
    step.detail = `Coupée par le quota. ${step.detail || ''}`.trim();
    this.held.push({
      ...step, id: `${step.id}-bis`, label: `${step.label} (reprise)`, args: resumeArgs(step.args, logText),
      status: 'pending', outcome: null, detail: '', durationMs: 0, tokenUsage: undefined,
    });
  }
}
