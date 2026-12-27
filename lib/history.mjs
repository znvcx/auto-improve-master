import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildStepSummary } from './step-summary.mjs';

const MAX_RUNS_STORED = 30;
const MAX_STEP_LOG_CHARS = 200_000;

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
    await Promise.all(toDelete.map((f) => fsp.unlink(path.join(runsDir, f)).catch(() => {})));
  }

  return record;
}

// Écriture par renommage : une coupure ne laisse pas un fichier à moitié écrit.
async function writeRecord(runsDir, record) {
  const file = path.join(runsDir, `${record.id}.json`);
  await fsp.writeFile(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await fsp.rename(`${file}.tmp`, file);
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

export async function listRuns(runsDir) {
  if (!fs.existsSync(runsDir)) return [];
  const files = (await fsp.readdir(runsDir)).filter((f) => f.endsWith('.json')).sort().reverse();
  const runs = await Promise.all(
    files.slice(0, MAX_RUNS_STORED).map(async (file) => {
      try {
        const data = JSON.parse(await fsp.readFile(path.join(runsDir, file), 'utf8'));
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
      } catch {
        return null;
      }
    }),
  );
  return runs.filter(Boolean);
}

export async function listModelResults(runsDir, limit = MAX_RUNS_STORED) {
  if (!fs.existsSync(runsDir)) return [];
  const files = (await fsp.readdir(runsDir)).filter((f) => f.endsWith('.json')).sort().reverse();
  const results = new Map();
  let cycles = 0;
  for (const file of files.slice(0, MAX_RUNS_STORED)) {
    const run = await getRun(runsDir, file.slice(0, -5));
    if (run?.complete === false || !Array.isArray(run?.queue)) continue;
    for (const step of run.queue) {
      if (!step || (step.status !== 'done' && step.status !== 'failed') || step.dryRun
        || step.runnerStarted === false || step.forceStopped
        || ['simulation', 'annulé', 'interrompu', 'en attente', 'quota épuisé'].includes(step.outcome)
        || /^(Coupée par le quota\.|Aucune issue ouverte à traiter$|0 PR ouverte$|Projet introuvable$|run\.mjs du projet trop ancien)/.test(step.detail || '')
        || typeof step.provider !== 'string' || !step.provider
        || typeof step.model !== 'string' || !step.model) continue;
      const key = JSON.stringify([step.provider, step.model]);
      let counts = results.get(key);
      if (!counts) {
        counts = { provider: step.provider, model: step.model, successes: 0, failures: 0 };
        results.set(key, counts);
      }
      if (step.status === 'failed') counts.failures += 1;
      else counts.successes += 1;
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
