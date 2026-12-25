// Carte d'un projet : projet → étapes (un sous-agent, une issue, les PR…) → passes, tirées des cycles enregistrés.
import { buildStepSummary, failureReason } from './step-summary.mjs';

export { failureReason };

const LOG_TAIL_CHARS = 1500;

// Lignes du journal qui méritent d'être relevées.
const NOTABLE = [
  /^Issue créée : /,
  /^Issue déjà existante : /,
  /^Correctif refusé conservé : /,
  /^Contre-expertise par /,
  /^VERDICT\s*:/i,
  /^Deuxième échec /,
  /^Pilote : /,
  /^Bascule automatique /,
  /^\[avertissement\]/,
  /^⏱ /,
  /^Constats non publiés/,
];

export function notablePoints(logText) {
  const lines = logText.split('\n').map((l) => l.trim()).filter((l) => NOTABLE.some((re) => re.test(l)));
  return [...new Set(lines)].slice(0, 12);
}

/** Rattache une étape à son sujet : le sous-agent ou l'issue annoncé par le script, sinon son type. */
export function stageOf(step, logText) {
  if (step.kind === 'prs') return { key: 'prs', title: 'Revue des Pull Requests', area: 'PR' };
  if (step.kind === 'deploy') return { key: 'deploy', title: 'Déploiement', area: 'production' };
  if (step.kind === 'wrapup') return { key: 'wrapup', title: 'Fin de journée', area: 'git' };
  const head = logText.match(/^=== .*: ((?:tâche|sous-agent) \d+\/\d+|issue #\d+) ===\s*\n\[([^\]\n]*)\] ([^\n]*)/m);
  if (head) {
    const issue = head[1].match(/#(\d+)/)?.[1];
    const title = head[3].replace(/\s*\(zone sensible[^)]*\)\s*$/, '').trim();
    return issue ? { key: `issue-${issue}`, title, area: 'issue' } : { key: `task-${title}`, title, area: head[2] };
  }
  // Étape sans en-tête : jamais lancée, coupée au démarrage ou sans rien à traiter.
  return step.kind === 'issue' || step.kind === 'issues'
    ? { key: 'issues', title: 'Issues GitHub', area: 'issue' }
    : { key: 'other', title: 'Étapes sans sous-agent', area: 'catalogue' };
}

/** Résumé de la tâche prévue pour une étape, tiré de tasks.json ou du type d'étape. */
export function stageSummary(stage, tasksByTitle) {
  if (stage.key.startsWith('task-')) {
    const t = tasksByTitle.get(stage.title.trim()) || tasksByTitle.get(stage.title.trim().toLowerCase());
    if (t) return { focus: (t.focus || '').trim(), scope: t.scope || '', sensitive: Boolean(t.sensitive) };
  }
  if (stage.key === 'prs') return { focus: 'Analyse des Pull Requests ouvertes sur GitHub (revue de code et retours).', scope: '', sensitive: false };
  if (stage.key === 'deploy') return { focus: 'Déploiement du projet selon sa configuration (GitHub Actions ou YunoHost).', scope: '', sensitive: false };
  if (stage.key === 'wrapup') return { focus: 'Vérification des tests, synchronisation Git et clôture de journée.', scope: '', sensitive: false };
  if (stage.key === 'issues') return { focus: 'Traitement des issues GitHub ouvertes étiquetées auto-improve.', scope: '', sensitive: false };
  if (stage.key.startsWith('issue-')) {
    return { focus: `Résolution de l’issue GitHub #${stage.key.slice(6)} : ${stage.title}.`, scope: 'fix', sensitive: false };
  }
  return { focus: '', scope: '', sensitive: false };
}

export function toneOf(step) {
  if (step.status === 'running') return 'now';
  if (step.status === 'failed' || step.outcome === 'échec') return 'bad';
  if (step.status === 'done' && ['commit', 'déployé', 'terminé', 'partiel'].includes(step.outcome)) return 'ok';
  if (step.status === 'done' && step.kind === 'prs' && step.outcome !== 'rien à faire') return 'ok';
  return 'none';
}

/** `records` : cycles complets tels qu'enregistrés par saveRun. Les passes les plus récentes d'abord. */
export function buildMap(records, projectId, { tasks = [] } = {}) {
  const tasksByTitle = new Map();
  for (const t of tasks) {
    if (!t?.title) continue;
    tasksByTitle.set(t.title.trim(), t);
    tasksByTitle.set(t.title.trim().toLowerCase(), t);
  }
  const stages = new Map();
  const totals = { passes: 0, ok: 0, bad: 0, none: 0, now: 0 };
  const ordered = [...records].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));

  for (const record of ordered) {
    for (const step of [...(record.queue || [])].reverse()) {
      if (step.projectId !== projectId || step.status === 'pending' || step.status === 'skipped') continue;
      const log = (record.logsByStep?.[step.id] || '').replace(/\r/g, '');
      const { key, title, area } = stageOf(step, log);
      if (!stages.has(key)) {
        const meta = stageSummary({ key, title, area }, tasksByTitle);
        stages.set(key, { key, title, area, ...meta, attempts: [] });
      }
      const tone = toneOf(step);
      const tokens = Object.values(step.tokenUsage || {}).reduce((n, u) => n + (u.totalTokens || 0), 0);
      const stageMeta = stages.get(key);
      const summary = buildStepSummary(step, log, { taskFocus: stageMeta.focus });
      stageMeta.attempts.push({
        date: record.startedAt,
        label: step.label,
        outcome: step.outcome || (step.status === 'running' ? 'en cours' : step.status),
        tone,
        detail: step.detail || '',
        failureReason: tone === 'bad' ? failureReason(step, log) : '',
        summary,
        model: step.model || '',
        durationMs: step.durationMs || 0,
        tokens,
        points: notablePoints(log),
        commit: step.outcome === 'commit' ? step.detail?.match(/^[0-9a-f]{7,40}\b/)?.[0] ?? null : null,
        logTail: log.trim().slice(-LOG_TAIL_CHARS),
      });
      totals.passes += 1;
      totals[tone] += 1;
    }
  }
  return { stages: [...stages.values()], totals };
}
