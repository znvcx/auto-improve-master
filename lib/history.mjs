import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { mapLimit } from './exec.mjs';
import { buildStepSummary } from './step-summary.mjs';

const MAX_RUNS_STORED = 30;
export const MAX_STEP_LOG_CHARS = 200_000;

// Un cycle terminé ne change plus : ce qu'on en tire est gardé tant que son fichier n'a pas bougé.
const runInfoCache = new Map(); // fichier -> { stamp, summary, verdicts }

/** Identifiants des cycles gardés, du plus récent au plus ancien. */
export async function listRunIds(runsDir) {
  if (!fs.existsSync(runsDir)) return [];
  return (await fsp.readdir(runsDir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, MAX_RUNS_STORED).map((f) => f.slice(0, -5));
}

/** Compteurs et verdicts d'un cycle, ou null s'il est illisible. */
async function runInfo(runsDir, id) {
  const file = path.join(runsDir, `${id}.json`);
  try {
    const { mtimeMs, size } = await fsp.stat(file);
    const stamp = `${mtimeMs}:${size}`;
    const hit = runInfoCache.get(file);
    if (hit?.stamp === stamp) return hit;
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    const info = { stamp, summary: summarizeRun(data), verdicts: runVerdicts(data) };
    runInfoCache.set(file, info);
    return info;
  } catch {
    runInfoCache.delete(file);
    return null;
  }
}

export function truncateLog(text, maxChars = MAX_STEP_LOG_CHARS) {
  if (!text || text.length <= maxChars) return text || '';
  return `[... tronqué (${text.length - maxChars} car. omis) ...]\n` + text.slice(-maxChars);
}

export async function saveRun(runsDir, { id: runId, complete = true, startedAt, finishedAt, queue, logsByStep, tokenUsageByModel = {} }) {
  if (!queue || queue.length === 0) return null;
  await fsp.mkdir(runsDir, { recursive: true });

  const stamp = (finishedAt || new Date().toISOString()).replace(/[:.]/g, '-').slice(0, 19);
  const id = runId || `run-${stamp}`;
  const trimmedLogs = {};
  for (const step of queue) {
    if (logsByStep[step.id]) {
      trimmedLogs[step.id] = truncateLog(logsByStep[step.id]);
    }
  }

  const record = {
    id,
    complete,
    startedAt,
    finishedAt,
    stepsCount: queue.length,
    failedCount: queue.filter((s) => s.status === 'failed').length,
    commitsCount: queue.filter((s) => s.outcome === 'commit' || s.outcome === 'déployé').length,
    durationMs: queue.reduce((acc, s) => acc + (s.durationMs || 0), 0),
    tokenUsageByModel,
    queue,
    logsByStep: trimmedLogs,
  };

  await writeRecord(runsDir, record);

  const files = (await fsp.readdir(runsDir)).filter((f) => f.endsWith('.json')).sort();
  if (files.length > MAX_RUNS_STORED) {
    const toDelete = files.slice(0, files.length - MAX_RUNS_STORED);
    for (const f of toDelete) runInfoCache.delete(path.join(runsDir, f));
    await Promise.all(toDelete.map((f) => fsp.unlink(path.join(runsDir, f)).catch(() => {})));
  }

  return record;
}

const writeLocks = new Map();

// Écriture par renommage : une coupure ne laisse pas un fichier à moitié écrit.
export async function writeRecord(runsDir, record) {
  const file = path.join(runsDir, `${record.id}.json`);
  const write = async () => {
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fsp.writeFile(tmp, `${JSON.stringify(record)}\n`, 'utf8');
      await fsp.rename(tmp, file);
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {});
      throw err;
    }
  };
  const prev = writeLocks.get(file) ?? Promise.resolve();
  const done = prev.then(write, write);
  writeLocks.set(file, done);
  done.finally(() => {
    if (writeLocks.get(file) === done) writeLocks.delete(file);
  }).catch(() => {});
  return done;
}

/** Au démarrage : les cycles restés ouverts ont été coupés. Ils sont clos et marqués comme tels. */
export async function recoverRuns(runsDir) {
  if (!fs.existsSync(runsDir)) return 0;
  let recovered = 0;
  for (const file of (await fsp.readdir(runsDir)).filter((f) => f.endsWith('.json'))) {
    try {
      const record = JSON.parse(await fsp.readFile(path.join(runsDir, file), 'utf8'));
      if (record.complete !== false) continue;
      for (const step of record.queue) {
        if (step.status === 'running') {
          step.status = 'failed';
          step.outcome = 'interrompu';
          step.detail = 'Coupé en cours de route : vérifie les modifications non commitées du projet';
          step.summary = buildStepSummary(step, record.logsByStep?.[step.id] || '');
        } else if (step.status === 'pending') {
          step.status = 'skipped';
          step.outcome = 'interrompu';
          step.detail = 'Jamais lancée';
          step.summary = buildStepSummary(step, '');
        }
      }
      Object.assign(record, {
        complete: true,
        interrupted: true,
        failedCount: record.queue.filter((s) => s.status === 'failed').length,
        commitsCount: record.queue.filter((s) => s.outcome === 'commit' || s.outcome === 'déployé').length,
      });
      await writeRecord(runsDir, record);
      recovered += 1;
    } catch (err) {
      console.error(`Historique ${file} illisible :`, err.message);
    }
  }
  return recovered;
}

function summarizeRun(data) {
  const queue = data.queue || [];
  const summaries = queue.map((s) => s.summary || buildStepSummary(s, data.logsByStep?.[s.id] || ''));
  return {
    id: data.id,
    interrupted: Boolean(data.interrupted),
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    stepsCount: data.stepsCount,
    failedCount: data.failedCount,
    commitsCount: data.commitsCount,
    achievedCount: summaries.filter((s) => s.achieved === 'yes').length,
    notAchievedCount: summaries.filter((s) => s.achieved === 'no').length,
    durationMs: data.durationMs,
    tokenUsageByModel: data.tokenUsageByModel || {},
    projects: [...new Set(queue.map((s) => s.projectName))],
  };
}

export async function listRuns(runsDir) {
  const infos = await mapLimit(await listRunIds(runsDir), 4, (id) => runInfo(runsDir, id));
  return infos.filter(Boolean).map((i) => structuredClone(i.summary));
}

function reviewVerdict(step, log) {
  if (!step.review || step.dryRun || step.forceStopped || step.runnerStarted === false
    || !['done', 'failed'].includes(step.status) || !['commit', 'échec'].includes(step.outcome)
    || /^Coupée par le quota\./.test(step.detail || '')) return null;
  const final = log.match(/^Contre-expertise finale : (acceptée|refusée|sans verdict)\s*\r?\n=== Résultat : /m)?.[1];
  if (final) return final;

  // Les anciens runners n'écrivent pas de verdict final explicite.
  if (step.status === 'failed' && step.outcome === 'échec'
    && /^Refusé par la contre-expertise : retour arrière\./.test(step.detail || '')) return 'refusée';
  if (step.status !== 'done' || step.outcome !== 'commit') return null;
  const lastAttempt = log.split(/^Nouvelle tentative\b/m).at(-1);
  const review = lastAttempt.split(/^Contre-expertise par /m);
  if (review.length < 2 || /\[avertissement\] Contre-expertise indisponible/.test(review.at(-1))) return null;
  const verdict = [...review.at(-1).matchAll(/^[^\w\r\n]*VERDICT\s*:\s*(OK|REJET)\b/gim)].at(-1)?.[1];
  return verdict?.toUpperCase() === 'OK' ? 'acceptée' : null;
}

/** Verdicts de contre-expertise d'un cycle : [{ provider, model, accepted }], ou null s'il ne compte pas. */
function runVerdicts(run) {
  if (run?.complete === false || !Array.isArray(run?.queue)) return null;
  const verdicts = [];
  for (const step of run.queue) {
    if (!step || typeof step.provider !== 'string' || !step.provider
      || typeof step.model !== 'string' || !step.model) continue;
    const verdict = reviewVerdict(step, run.logsByStep?.[step.id] || '');
    if (verdict !== 'acceptée' && verdict !== 'refusée') continue;
    verdicts.push({ provider: step.provider, model: step.model, accepted: verdict === 'acceptée' });
  }
  return verdicts;
}

export async function listModelResults(runsDir, limit = MAX_RUNS_STORED) {
  const results = new Map();
  let cycles = 0;
  for (const id of await listRunIds(runsDir)) {
    const verdicts = (await runInfo(runsDir, id))?.verdicts;
    if (!verdicts) continue;
    for (const { provider, model, accepted } of verdicts) {
      const key = JSON.stringify([provider, model]);
      const counts = results.get(key) ?? { provider, model, successes: 0, failures: 0 };
      results.set(key, counts);
      if (accepted) counts.successes += 1;
      else counts.failures += 1;
    }
    if (++cycles >= limit) break;
  }
  return [...results.values()].map((counts) => {
    const total = counts.successes + counts.failures;
    const score = Math.round(100 * counts.successes / total);
    return { ...counts, total, score, errorRate: 100 - score };
  });
}

export async function getRun(runsDir, runId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) return null;
  const filePath = path.join(runsDir, `${runId}.json`);
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}
