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

  const rawUtil = typeof windowData.utilization_precise === 'number'
    ? windowData.utilization_precise
    : windowData.utilization;
  const usedPercent = typeof rawUtil === 'number' ? Math.max(0, Math.min(100, Math.round(rawUtil))) : null;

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
