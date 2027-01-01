// Calcul et agrégation intelligente des statistiques de passes par projet.
// Source de vérité : `state.stats` persisté dans `.auto-improve/state.json`
// (qui survit à la troncature à 300 entrées de `state.history`), avec migration
// automatique et idempotente depuis `state.history` pour les projets existants.

/** Retourne un compteur de passes vide. */
export function emptyPassStats() {
  return {
    totalPasses: 0,
    commits: 0,
    noChange: 0,
    failed: 0,
    interrupted: 0,
    quotaHits: 0,
    tokens: 0,
    catalogPasses: 0,
    issuePasses: 0,
    curePasses: 0,
    firstPassAt: null,
    lastPassAt: null,
  };
}

/** Détermine si un résultat correspond à une passe sans changement de code. */
function isNoChangeOutcome(outcome) {
  const norm = String(outcome || '').trim().toLowerCase();
  return norm === 'rien à faire' || norm === 'rien' || norm === 'constat' || norm === 'sans changement';
}

/** Étape d'une Cure : audit, correction d'un défaut, filet de tests, bilan. */
const isCureEntry = (entry) => String(entry?.id || '').startsWith('cure-');

/** Retourne un entier positif ou 0. */
function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Met à jour un objet `stats` (en place) à partir d'une entrée d'historique. */
export function applyEntryToPassStats(stats, entry) {
  if (!entry || typeof entry !== 'object') return stats;
  const isQuota = Boolean(entry.quota);
  const isWaiting = Boolean(entry.waiting);
  const isInterrupted = Boolean(entry.interrupted);
  const isIssue = String(entry.id || '').startsWith('issue-');
  const tokens = toCount(entry.tokens);
  const date = typeof entry.date === 'string' && entry.date ? entry.date : null;

  stats.tokens += tokens;

  if (isQuota || isWaiting) {
    stats.quotaHits += 1;
    return stats;
  }

  if (isInterrupted) {
    stats.interrupted += 1;
    return stats;
  }

  stats.totalPasses += 1;
  if (isIssue) stats.issuePasses += 1;
  else if (isCureEntry(entry)) stats.curePasses += 1;
  else stats.catalogPasses += 1;

  const outcome = String(entry.outcome || '').trim().toLowerCase();
  if (outcome === 'commit' || outcome === 'déployé') {
    stats.commits += 1;
  } else if (outcome === 'échec') {
    stats.failed += 1;
  } else if (isNoChangeOutcome(outcome)) {
    stats.noChange += 1;
  }

  if (date) {
    if (!stats.firstPassAt || date < stats.firstPassAt) stats.firstPassAt = date;
    if (!stats.lastPassAt || date > stats.lastPassAt) stats.lastPassAt = date;
  }

  return stats;
}

/** Reconstruit les statistiques complètes à partir de la liste `history`. */
export function buildPassStatsFromHistory(history = []) {
  const stats = emptyPassStats();
  if (!Array.isArray(history)) return stats;
  for (const entry of history) {
    applyEntryToPassStats(stats, entry);
  }
  return stats;
}

/** Normalise un objet `state.stats` existant, ou le calcule depuis `state.history`. */
export function resolvePassStats(runState = {}) {
  const raw = runState && typeof runState === 'object' ? runState.stats : null;
  if (raw && typeof raw === 'object' && Number.isFinite(Number(raw.totalPasses))) {
    // Anciens compteurs : les passes de Cure étaient dans le total, mais rangées avec l'entretien. L'historique les retrouve.
    const counted = raw.curePasses !== undefined;
    const curePasses = counted ? toCount(raw.curePasses)
      : Math.min(toCount(raw.catalogPasses), buildPassStatsFromHistory(runState.history).curePasses);
    return {
      totalPasses: toCount(raw.totalPasses),
      commits: toCount(raw.commits),
      noChange: toCount(raw.noChange),
      failed: toCount(raw.failed),
      interrupted: toCount(raw.interrupted),
      quotaHits: toCount(raw.quotaHits),
      tokens: toCount(raw.tokens),
      catalogPasses: toCount(raw.catalogPasses) - (counted ? 0 : curePasses),
      issuePasses: toCount(raw.issuePasses),
      curePasses,
      firstPassAt: typeof raw.firstPassAt === 'string' && raw.firstPassAt ? raw.firstPassAt : null,
      lastPassAt: typeof raw.lastPassAt === 'string' && raw.lastPassAt ? raw.lastPassAt : null,
      persisted: true,
    };
  }
  return {
    ...buildPassStatsFromHistory(runState?.history || []),
    persisted: false,
  };
}

/**
 * Calcule le résumé intelligent affiché par le tableau de bord et l'API.
 * Prend en compte la fenêtre d'activité récente et la règle d'inclusion des coupures.
 */
export function computePassStatsSummary(runState = {}, {
  includeInterrupted = false,
  recentDays = 7,
  nowMs = Date.now(),
} = {}) {
  const base = resolvePassStats(runState);
  const days = Math.max(1, Math.min(90, Number(recentDays) || 7));
  const cutoffMs = nowMs - days * 86_400_000;

  let recentPasses = 0;
  let recentCommits = 0;
  for (const entry of Array.isArray(runState?.history) ? runState.history : []) {
    if (!entry || entry.quota || entry.waiting) continue;
    if (entry.interrupted && !includeInterrupted) continue;
    const t = entry.date ? Date.parse(entry.date) : NaN;
    if (!Number.isFinite(t) || t < cutoffMs) continue;
    recentPasses += 1;
    const outcome = String(entry.outcome || '').trim().toLowerCase();
    if (outcome === 'commit' || outcome === 'déployé') recentCommits += 1;
  }

  const displayedTotal = includeInterrupted ? base.totalPasses + base.interrupted : base.totalPasses;
  // Réussite = passes menées sans échec : « rien à faire » après vérification n'est pas un raté.
  const successRate = base.totalPasses > 0 ? Math.round(((base.totalPasses - base.failed) / base.totalPasses) * 100) : null;
  const avgTokensPerPass = base.totalPasses > 0 && base.tokens > 0 ? Math.round(base.tokens / base.totalPasses) : 0;
  const tokensPerCommit = base.commits > 0 && base.tokens > 0 ? Math.round(base.tokens / base.commits) : 0;

  return {
    totalPasses: displayedTotal,
    completedPasses: base.totalPasses,
    commits: base.commits,
    noChange: base.noChange,
    failed: base.failed,
    interrupted: base.interrupted,
    quotaHits: base.quotaHits,
    tokens: base.tokens,
    catalogPasses: base.catalogPasses,
    issuePasses: base.issuePasses,
    curePasses: base.curePasses,
    firstPassAt: base.firstPassAt,
    lastPassAt: base.lastPassAt,
    persisted: base.persisted,
    successRate,
    avgTokensPerPass,
    tokensPerCommit,
    recentDays: days,
    recentPasses,
    recentCommits,
    includeInterrupted: Boolean(includeInterrupted),
  };
}

/** Extrait un hash de commit éventuel et un résumé lisible d'une ligne de détail. */
export function parsePassDetail(detail = '') {
  const text = String(detail || '').trim();
  const match = text.match(/^([0-9a-f]{7,40})\s+(.+)$/i);
  if (match) {
    return { commit: match[1], improvement: match[2].trim() };
  }
  return { commit: null, improvement: text };
}

/** Parse un fichier JSONL (`pass-history.jsonl`) en ignorant les lignes vides ou corrompues. */
export function parsePassHistoryJsonl(content = '') {
  if (!content || typeof content !== 'string') return [];
  const entries = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') entries.push(parsed);
    } catch {
      // ignore une ligne tronquée
    }
  }
  return entries;
}

/** Fusionne et déduplique les entrées de `pass-history.jsonl` et `state.history` par ordre chronologique. */
export function mergePassHistory(jsonlEntries = [], stateHistory = []) {
  const map = new Map();
  const add = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const key = `${entry.date || ''}|${entry.id || ''}|${entry.outcome || ''}`;
    if (!map.has(key)) map.set(key, entry);
  };
  for (const entry of Array.isArray(jsonlEntries) ? jsonlEntries : []) add(entry);
  for (const entry of Array.isArray(stateHistory) ? stateHistory : []) add(entry);
  return [...map.values()].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

const CURE_TITLES = { 'cure-audit': 'Cure : audit du projet', 'cure-filet': 'Cure : filet de tests', 'cure-bilan': 'Cure : bilan' };

/**
 * Construit la série temporelle ascendante et le journal des améliorations d'un projet.
 * Utile pour afficher la courbe de progression et le détail de chaque passe.
 */
export function buildProjectEvolution(runState = {}, {
  jsonlEntries = [],
  tasks = [],
  includeInterrupted = false,
  recentDays = 7,
  maxPoints = 200,
  nowMs = Date.now(),
  limit = null,
  offset = 0,
  filter = 'all',
  q = '',
  timelineOnly = false,
  aroundPass = null,
} = {}) {
  const merged = mergePassHistory(jsonlEntries, runState?.history || []);
  const taskMap = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (t && t.id) taskMap.set(String(t.id), t);
  }

  let passNumber = 0;
  let cumulativeCommits = 0;
  let cumulativeNoChange = 0;
  let cumulativeFailed = 0;
  let cumulativeInterrupted = 0;
  let quotaHits = 0;
  let totalTokens = 0;
  const areasMap = new Map();
  const timeline = [];

  for (const entry of merged) {
    const isQuota = Boolean(entry.quota || entry.waiting);
    const isInterrupted = Boolean(entry.interrupted);
    const tokens = toCount(entry.tokens);
    totalTokens += tokens;

    if (isQuota) {
      quotaHits += 1;
      continue;
    }
    if (isInterrupted) {
      cumulativeInterrupted += 1;
      if (!includeInterrupted) continue;
    }

    const id = String(entry.id || '');
    const isIssue = id.startsWith('issue-');
    const isCure = isCureEntry(entry);
    const task = taskMap.get(id);
    const issueNum = isIssue ? id.slice(6) : null;
    const title = task?.title || (issueNum ? `Issue #${issueNum}` : isCure ? CURE_TITLES[id] ?? `Cure : défaut ${id.slice(5)}` : id || 'Passe');
    const area = task?.area || (isIssue ? 'issue' : isCure ? 'cure' : 'catalogue');
    const outcome = String(entry.outcome || '').trim().toLowerCase();
    const { commit, improvement } = parsePassDetail(entry.detail);

    passNumber += 1;
    let status = 'other';
    if (isInterrupted) {
      status = 'interrupted';
    } else if (outcome === 'commit' || outcome === 'déployé') {
      cumulativeCommits += 1;
      status = 'commit';
      areasMap.set(area, (areasMap.get(area) || 0) + 1);
    } else if (outcome === 'échec') {
      cumulativeFailed += 1;
      status = 'failed';
    } else if (isNoChangeOutcome(outcome)) {
      cumulativeNoChange += 1;
      status = 'no_change';
    }

    timeline.push({
      passNumber,
      id,
      kind: isIssue ? 'issue' : isCure ? 'cure' : 'catalog',
      date: typeof entry.date === 'string' && entry.date ? entry.date : null,
      title,
      area,
      outcome: entry.outcome || status,
      status,
      commit,
      improvement: improvement || (status === 'no_change' ? 'Aucun changement nécessaire' : ''),
      tokens,
      cumulativeCommits,
      cumulativePasses: passNumber,
      cumulativeNoChange,
      cumulativeFailed,
    });
  }

  // Si state.stats contient un historique antérieur déjà tronqué avant l'activation de pass-history.jsonl,
  // on décale la courbe pour rester cohérent avec le total officiel persisté.
  const baseStats = computePassStatsSummary(runState, { includeInterrupted, recentDays, nowMs });
  const offsetPasses = Math.max(0, baseStats.totalPasses - passNumber);
  const offsetCommits = Math.max(0, baseStats.commits - cumulativeCommits);
  if (offsetPasses > 0 || offsetCommits > 0) {
    for (const item of timeline) {
      item.passNumber += offsetPasses;
      item.cumulativePasses += offsetPasses;
      item.cumulativeCommits += offsetCommits;
    }
  }

  const maxChartPoints = Math.max(20, Math.min(1000, Number(maxPoints) || 200));
  let chartPoints = timelineOnly ? [] : timeline;
  if (!timelineOnly && timeline.length > maxChartPoints) {
    // Échantillonnage régulier en conservant toujours la première et la dernière passe.
    const step = (timeline.length - 1) / (maxChartPoints - 1);
    const picked = new Set([0, timeline.length - 1]);
    for (let i = 1; i < maxChartPoints - 1; i++) picked.add(Math.round(i * step));
    chartPoints = [...picked].sort((a, b) => a - b).map((idx) => timeline[idx]);
  }

  const areas = timelineOnly
    ? []
    : [...areasMap.entries()]
      .map(([area, count]) => ({ area, count }))
      .sort((a, b) => b.count - a.count);

  const summary = {
    totalPasses: Math.max(baseStats.totalPasses, passNumber + offsetPasses),
    commits: Math.max(baseStats.commits, cumulativeCommits + offsetCommits),
    noChange: Math.max(baseStats.noChange, cumulativeNoChange),
    failed: Math.max(baseStats.failed, cumulativeFailed),
    interrupted: Math.max(baseStats.interrupted, cumulativeInterrupted),
    quotaHits: Math.max(baseStats.quotaHits, quotaHits),
    tokens: Math.max(baseStats.tokens, totalTokens),
    successRate: baseStats.successRate,
    recentDays: baseStats.recentDays,
    recentPasses: baseStats.recentPasses,
    recentCommits: baseStats.recentCommits,
    firstPassAt: timeline[0]?.date || baseStats.firstPassAt,
    lastPassAt: timeline[timeline.length - 1]?.date || baseStats.lastPassAt,
    hasArchivedOffset: offsetPasses > 0,
    totalRecordedInTimeline: timeline.length,
    chartSampled: !timelineOnly && timeline.length > chartPoints.length,
  };

  if (limit !== null && limit !== undefined) {
    const pageLimit = Math.max(1, Math.min(500, Math.floor(Number(limit)) || 100));
    let pageOffset = Math.max(0, Math.floor(Number(offset)) || 0);
    const activeFilter = ['all', 'commit', 'catalog', 'issue', 'cure', 'failed'].includes(filter) ? filter : 'all';
    const search = String(q || '').trim().toLowerCase().slice(0, 200);

    let filtered = [...timeline].reverse();
    if (activeFilter !== 'all' || search) {
      filtered = filtered.filter((item) => {
        if (activeFilter === 'commit' && item.status !== 'commit') return false;
        if (activeFilter === 'catalog' && item.kind !== 'catalog') return false;
        if (activeFilter === 'issue' && item.kind !== 'issue') return false;
        if (activeFilter === 'cure' && item.kind !== 'cure') return false;
        if (activeFilter === 'failed' && item.status !== 'failed') return false;
        if (search) {
          const hay = `${item.title} ${item.area} ${item.improvement} ${item.commit || ''} ${item.id}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });
    }

    const targetPass = Number.isFinite(Number(aroundPass)) && Number(aroundPass) > 0
      ? Math.floor(Number(aroundPass))
      : null;
    if (targetPass !== null) {
      const targetIdx = filtered.findIndex((item) => item.passNumber === targetPass);
      if (targetIdx !== -1) {
        pageOffset = Math.floor(targetIdx / pageLimit) * pageLimit;
      }
    }

    const total = filtered.length;
    const pageTimeline = filtered.slice(pageOffset, pageOffset + pageLimit);
    return {
      stats: summary,
      chartPoints,
      timeline: pageTimeline,
      areas,
      pagination: {
        offset: pageOffset,
        limit: pageLimit,
        total,
        hasMore: pageOffset + pageTimeline.length < total,
      },
    };
  }

  return { stats: summary, chartPoints, timeline, areas };
}
