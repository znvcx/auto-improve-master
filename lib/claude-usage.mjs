import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CACHE_TTL_MS = 60_000;

let cachedResult = null;
let cachedAt = 0;

/**
 * Compute normalized utilization and remaining-time percentage for a rate-limit window.
 */
export function computeWindowStats(windowData, periodMs, nowMs = Date.now()) {
  if (!windowData || typeof windowData !== 'object') return null;

  const rawUtil = Number.isFinite(windowData.utilization_precise)
    ? windowData.utilization_precise
    : windowData.utilization;
  const usedPercent = Number.isFinite(rawUtil) ? Math.max(0, Math.min(100, Math.round(rawUtil))) : null;

  let resetsAtMs = null;
  if (typeof windowData.resets_at === 'string' && windowData.resets_at.trim() !== '') {
    const parsed = Date.parse(windowData.resets_at);
    if (!Number.isNaN(parsed)) resetsAtMs = parsed;
  } else if (typeof windowData.resets_at === 'number') {
    resetsAtMs = windowData.resets_at > 1e12 ? windowData.resets_at : windowData.resets_at * 1000;
  }

  if (resetsAtMs !== null && !Number.isFinite(new Date(resetsAtMs).getTime())) {
    resetsAtMs = null;
  }

  let remainingMs = null;
  let timeRemainingPercent = null;
  if (resetsAtMs !== null && periodMs > 0) {
    remainingMs = Math.max(0, resetsAtMs - nowMs);
    timeRemainingPercent = Math.max(0, Math.min(100, Math.round((remainingMs / periodMs) * 100)));
  }

  return {
    usedPercent,
    resetsAt: resetsAtMs !== null ? new Date(resetsAtMs).toISOString() : null,
    remainingMs,
    timeRemainingPercent,
    periodMs,
  };
}

function readOAuthToken(credentialsPath = path.join(os.homedir(), '.claude', '.credentials.json')) {
  if (!fs.existsSync(credentialsPath)) {
    return { error: 'Fichier ~/.claude/.credentials.json introuvable' };
  }
  try {
    const raw = fs.readFileSync(credentialsPath, 'utf8');
    const parsed = JSON.parse(raw);
    const oauth = parsed?.claudeAiOauth;
    if (!oauth?.accessToken) {
      return { error: 'Jeton OAuth Claude absent' };
    }
    if (typeof oauth.expiresAt === 'number' && oauth.expiresAt <= Date.now()) {
      return { error: 'Jeton OAuth Claude expiré (relance claude pour le rafraîchir)' };
    }
    return { token: oauth.accessToken };
  } catch (err) {
    return { error: `Lecture des identifiants Claude impossible : ${err.message}` };
  }
}

/**
 * Fetch Claude 5-hour and 7-day usage from Anthropic's OAuth usage endpoint with a short cache.
 */
export async function getClaudeUsage({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedResult && now - cachedAt < CACHE_TTL_MS) {
    return cachedResult;
  }

  const creds = readOAuthToken();
  if (!creds.token) {
    return { available: false, error: creds.error, fetchedAt: new Date(now).toISOString() };
  }

  try {
    const res = await fetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/auto-improve-master',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      const result = {
        available: false,
        error: `API Claude HTTP ${res.status}`,
        fetchedAt: new Date(now).toISOString(),
      };
      cachedResult = result;
      cachedAt = now;
      return result;
    }

    const data = await res.json();
    const result = {
      available: true,
      fetchedAt: new Date(now).toISOString(),
      fiveHour: computeWindowStats(data.five_hour, FIVE_HOURS_MS, now),
      sevenDay: computeWindowStats(data.seven_day, SEVEN_DAYS_MS, now),
    };
    cachedResult = result;
    cachedAt = now;
    return result;
  } catch (err) {
    return {
      available: false,
      error: err?.name === 'TimeoutError' ? 'Délai dépassé (API Claude)' : (err?.message || 'Erreur réseau'),
      fetchedAt: new Date(now).toISOString(),
    };
  }
}

const DEFAULT_CLAUDE_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const DEFAULT_MODELS_CACHE_TTL_MS = 5 * 60_000;
let cachedModels = null;
let cachedModelsAt = 0;

/**
 * Transforme la réponse JSON de `GET /v1/models` d'Anthropic en liste `{ id, label }[]`.
 */
export function parseClaudeModelsResponse(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const seen = new Set();
  const models = [];
  for (const item of list) {
    const id = String(item?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = String(item?.display_name || id).trim() || id;
    models.push({ id, label });
  }
  return models;
}

/**
 * Vérifie que l'URL des modèles Claude cible bien https://api.anthropic.com sans port ni identifiants.
 */
export function isAllowedAnthropicModelsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'api.anthropic.com' &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Récupère dynamiquement la liste des modèles Claude depuis l'API Anthropic
 * (via ANTHROPIC_API_KEY ou le jeton OAuth Claude Code).
 */
export async function getClaudeModels({
  force = false,
  url = DEFAULT_CLAUDE_MODELS_URL,
  ttlMs = DEFAULT_MODELS_CACHE_TTL_MS,
  fetchImpl = globalThis.fetch,
  credentialsPath,
  apiKey = process.env.ANTHROPIC_API_KEY,
} = {}) {
  const now = Date.now();
  const effectiveTtl = Math.max(60_000, Number(ttlMs) || DEFAULT_MODELS_CACHE_TTL_MS);
  if (!force && cachedModels && now - cachedModelsAt < effectiveTtl) {
    return cachedModels;
  }

  const targetUrl = String(url || DEFAULT_CLAUDE_MODELS_URL).trim() || DEFAULT_CLAUDE_MODELS_URL;
  if (!isAllowedAnthropicModelsUrl(targetUrl)) {
    return cachedModels || [];
  }

  const headers = {
    'anthropic-version': '2023-06-01',
    Accept: 'application/json',
  };
  if (apiKey && String(apiKey).trim()) {
    headers['x-api-key'] = String(apiKey).trim();
  } else {
    const creds = readOAuthToken(credentialsPath);
    if (!creds.token) {
      return cachedModels || [];
    }
    headers.Authorization = `Bearer ${creds.token}`;
    headers['anthropic-beta'] = 'oauth-2025-04-20';
    headers['User-Agent'] = 'claude-code/auto-improve-master';
  }

  try {
    const res = await fetchImpl(targetUrl, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return cachedModels || [];
    const data = await res.json();
    const models = parseClaudeModelsResponse(data);
    if (models.length > 0) {
      cachedModels = models;
      cachedModelsAt = now;
      return models;
    }
  } catch {
    // Repli silencieux sur le cache existant ou la liste par défaut.
  }
  return cachedModels || [];
}
