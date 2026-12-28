import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { computeWindowStats, FIVE_HOURS_MS, SEVEN_DAYS_MS } from './claude-usage.mjs';

const USAGE_CACHE_TTL_MS = 60_000;
const MODELS_CACHE_TTL_MS = 5 * 60_000;
const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh' };

export const FALLBACK_CODEX_MODELS = [
  { id: 'gpt-6.2-sol:medium', label: 'GPT-6.2-Sol (Medium)' },
  { id: 'gpt-6.2-sol:high', label: 'GPT-6.2-Sol (High)' },
  { id: 'gpt-6-luna:medium', label: 'GPT-6-Luna (Medium)' },
];

let cachedUsage = null;
let cachedUsageAt = 0;
let cachedModels = null;
let cachedModelMeta = {};
let cachedModelsAt = 0;

/** Chemin de Codex CLI : l'installeur Windows officiel n'est pas toujours dans le PATH du serveur. */
export function resolveCodexCommand() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'codex';
}

/**
 * Arguments de `codex exec` (l'invite est lue sur stdin).
 * Un modèle s'écrit « nom:effort », par exemple « gpt-6.2-sol:high ».
 */
export function codexExecArgs(modelId, sandbox) {
  const [model, effort = 'medium'] = String(modelId).split(':');
  return [
    'exec', '--json', '--ephemeral',
    '--sandbox', sandbox,
    '--model', model,
    '-c', `model_reasoning_effort=${effort}`,
    '-c', 'approval_policy=never',
    '-',
  ];
}

/** Envoie une requête JSON-RPC à `codex app-server` (quota et modèles, sans consommer de tokens). */
function codexRequest(method, params, { timeoutMs = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveCodexCommand(), ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buffer = '';
    let settled = false;
    let timer = null;
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve(result);
    };
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    timer = setTimeout(() => finish(new Error('Codex ne répond pas.')), timeoutMs);

    child.on('error', (err) => finish(new Error(`Codex CLI introuvable : ${err.message}`)));
    child.on('close', () => finish(new Error('Codex s’est arrêté sans répondre.')));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== 1 && message.id !== 2) continue;
        if (message.error) {
          finish(new Error(message.error.message || 'Erreur Codex'));
        } else if (message.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method, params });
        } else {
          finish(null, message.result);
        }
      }
    });

    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'auto-improve-master', version: '1.0.0' } } });
  });
}

/** Normalise la réponse `account/rateLimits/read` en fenêtres 5 heures et 7 jours. */
export function parseCodexRateLimits(result, nowMs = Date.now()) {
  const limits = result?.rateLimits;
  if (!limits) {
    return { available: false, error: 'Réponse de quota Codex invalide', fetchedAt: new Date(nowMs).toISOString() };
  }

  // Les fenêtres sont reconnues à leur durée : certaines offres n'ont pas de limite sur 5 heures.
  const findWindow = (periodMs) => {
    const win = [limits.primary, limits.secondary].find((w) => w && w.windowDurationMins * 60_000 === periodMs);
    if (!win || typeof win.usedPercent !== 'number') return null;
    const resetsAt = win.resetsAt ? new Date(win.resetsAt * 1000).toISOString() : null;
    return computeWindowStats({ utilization_precise: win.usedPercent, resets_at: resetsAt }, periodMs, nowMs);
  };

  return {
    available: true,
    fetchedAt: new Date(nowMs).toISOString(),
    fiveHour: findWindow(FIVE_HOURS_MS),
    sevenDay: findWindow(SEVEN_DAYS_MS),
  };
}

export async function getCodexUsage({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedUsage && now - cachedUsageAt < USAGE_CACHE_TTL_MS) return cachedUsage;

  try {
    cachedUsage = parseCodexRateLimits(await codexRequest('account/rateLimits/read'), now);
  } catch (err) {
    cachedUsage = { available: false, error: err.message, fetchedAt: new Date(now).toISOString() };
  }
  cachedUsageAt = now;
  return cachedUsage;
}

/** Transforme la réponse `model/list` en une entrée `{ id, label }` par modèle et par effort. */
export function parseCodexModels(result) {
  const models = [];
  for (const m of result?.data || []) {
    if (!m?.model || m.hidden) continue;
    for (const { reasoningEffort } of m.supportedReasoningEfforts || []) {
      const effort = EFFORTS[reasoningEffort];
      if (effort) models.push({ id: `${m.model}:${reasoningEffort}`, label: `${m.displayName || m.model} (${effort})` });
    }
  }
  return models;
}

/** Extrait les métadonnées natives renvoyées par `model/list`, indexées par identifiant de modèle de base. */
export function parseCodexModelMetadata(result) {
  const meta = {};
  for (const m of result?.data || []) {
    if (!m?.model || m.hidden) continue;
    const key = String(m.model).trim().toLowerCase();
    const effortDescriptions = {};
    for (const entry of m.supportedReasoningEfforts || []) {
      if (entry?.reasoningEffort && entry?.description) {
        effortDescriptions[entry.reasoningEffort] = String(entry.description).trim();
      }
    }
    meta[key] = {
      source: 'codex-api',
      sourceLabel: 'API Codex',
      name: m.displayName || m.model,
      description: typeof m.description === 'string' ? m.description.trim() : '',
      defaultEffort: m.defaultReasoningEffort || null,
      supportedEfforts: (m.supportedReasoningEfforts || []).map((e) => e?.reasoningEffort).filter(Boolean),
      effortDescriptions,
      inputModalities: Array.isArray(m.inputModalities) ? m.inputModalities.filter(Boolean) : [],
      isDefault: Boolean(m.isDefault),
      upgrade: m.upgrade || null,
    };
  }
  return meta;
}

export async function getCodexModelsWithMeta({ force = false, ttlMs = MODELS_CACHE_TTL_MS } = {}) {
  const now = Date.now();
  if (force || !cachedModels || now - cachedModelsAt >= ttlMs) {
    try {
      const result = await codexRequest('model/list', {});
      const parsed = parseCodexModels(result);
      if (parsed.length > 0) {
        cachedModels = parsed;
        cachedModelMeta = parseCodexModelMetadata(result);
        cachedModelsAt = now;
      }
    } catch {
      // Codex absent ou déconnecté : on garde la liste précédente ou de secours.
    }
  }
  return {
    models: cachedModels || FALLBACK_CODEX_MODELS,
    meta: cachedModelMeta || {},
  };
}

export async function getCodexModels({ force = false } = {}) {
  const { models } = await getCodexModelsWithMeta({ force });
  return models;
}
