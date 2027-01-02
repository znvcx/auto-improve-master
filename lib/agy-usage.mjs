import fs from 'node:fs';
import path from 'node:path';
import { getCodexModelsWithMeta } from './codex.mjs';
import { runAsync } from './exec.mjs';
import { getGrokModels } from './grok.mjs';
import { computeWindowStats, FIVE_HOURS_MS, getClaudeModels, SEVEN_DAYS_MS } from './claude-usage.mjs';

const USAGE_CACHE_TTL_MS = 60_000;
const MODELS_CACHE_TTL_MS = 5 * 60_000;

/** Gemini en lecture seule : fichiers limités au projet, commandes dans le bac à sable du système (ni réseau, ni écriture ailleurs). */
export const AGY_READ_ONLY = ['--mode', 'plan', '--sandbox', '--settings', JSON.stringify({ toolPermission: 'proceed-in-sandbox', allowNonWorkspaceAccess: false })];

export const DEFAULT_MODELS = {
  claude: 'sonnet',
  agy: 'gemini-4-hydrogen-medium',
  codex: 'gpt-6.2-sol:medium',
  grok: 'grok-4.7:medium',
};

export const CLAUDE_MODELS = [
  { id: 'sonnet', label: 'Claude Sonnet (défaut)' },
  { id: 'opus', label: 'Claude Opus' },
  { id: 'haiku', label: 'Claude Haiku' },
];

export const FALLBACK_AGY_MODELS = [
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
];

let cachedUsage = null;
let cachedUsageAt = 0;
let cachedModels = null;
let cachedModelsAt = 0;

/**
 * Resolve the Antigravity CLI executable path, falling back to %LOCALAPPDATA%\agy\bin\agy.exe on Windows.
 */
export function resolveAgyCommand() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      const candidate = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'agy';
}

/**
 * Parse `agy usage --json` stdout into normalized 5-hour and 7-day quota stats.
 */
export function parseAgyUsageJson(rawStdout, nowMs = Date.now()) {
  const parsed = JSON.parse(rawStdout);
  const groups = parsed?.command?.data?.groups;
  if (!Array.isArray(groups)) {
    return { available: false, error: 'Réponse agy usage invalide', fetchedAt: new Date(nowMs).toISOString() };
  }

  const findBucket = (groupNamePattern, windowId) => {
    const group = groups.find((g) => groupNamePattern.test(g.name || ''));
    const bucket = group?.buckets?.find((b) => b.window === windowId);
    if (!bucket || !Number.isFinite(bucket.remaining_fraction)) return null;
    const periodMs = windowId === '5h' ? FIVE_HOURS_MS : SEVEN_DAYS_MS;
    const usedPercent = Math.max(0, Math.min(100, (1 - bucket.remaining_fraction) * 100));
    return computeWindowStats(
      { utilization_precise: usedPercent, resets_at: bucket.reset_time || null },
      periodMs,
      nowMs,
    );
  };

  return {
    available: true,
    fetchedAt: new Date(nowMs).toISOString(),
    fiveHour: findBucket(/gemini/i, '5h'),
    sevenDay: findBucket(/gemini/i, 'weekly'),
    thirdPartyFiveHour: findBucket(/claude|gpt/i, '5h'),
    thirdPartySevenDay: findBucket(/claude|gpt/i, 'weekly'),
  };
}

/**
 * Fetch Antigravity / Gemini 5-hour and 7-day quota usage via `agy usage --json`.
 */
export async function getAgyUsage({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedUsage && now - cachedUsageAt < USAGE_CACHE_TTL_MS) {
    return cachedUsage;
  }

  const agyBin = resolveAgyCommand();
  const res = await runAsync(agyBin, ['usage', '--json'], process.cwd(), { timeoutMs: 12_000 });
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || '').trim() || `agy usage a échoué (code ${res.status})`;
    const result = { available: false, error: errText, fetchedAt: new Date(now).toISOString() };
    cachedUsage = result;
    cachedUsageAt = now;
    return result;
  }

  try {
    const result = parseAgyUsageJson(res.stdout, now);
    cachedUsage = result;
    cachedUsageAt = now;
    return result;
  } catch (err) {
    return {
      available: false,
      error: `Analyse quota agy impossible : ${err.message}`,
      fetchedAt: new Date(now).toISOString(),
    };
  }
}

/**
 * Parse `agy models` stdout lines (`<slug>\t<label>`) into `{ id, label }[]`.
 */
export function parseAgyModelsOutput(stdout) {
  const models = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^fetching /i.test(trimmed)) continue;
    const parts = trimmed.split('\t');
    const id = parts[0].trim();
    const label = (parts[1] || id).trim();
    if (id) models.push({ id, label });
  }
  return models;
}

/**
 * Return available models for the `claude`, `agy`, `codex` and `grok` providers.
 */
export async function getAvailableModels({ force = false, claudeModelsUrl, modelsCacheTtlMs = MODELS_CACHE_TTL_MS } = {}) {
  const now = Date.now();
  const effectiveTtl = Math.max(60_000, Number(modelsCacheTtlMs) || MODELS_CACHE_TTL_MS);

  const loadAgy = async () => {
    let agyModels = cachedModels;
    if (force || !agyModels || now - cachedModelsAt >= effectiveTtl) {
      const agyBin = resolveAgyCommand();
      const res = await runAsync(agyBin, ['models'], process.cwd(), { timeoutMs: 12_000 });
      if (res.status === 0) {
        const parsed = parseAgyModelsOutput(res.stdout);
        if (parsed.length > 0) {
          agyModels = parsed;
          cachedModels = parsed;
          cachedModelsAt = now;
        }
      }
    }
    return agyModels && agyModels.length > 0 ? agyModels : FALLBACK_AGY_MODELS;
  };

  const [claudeModels, agyModels, codexResult, grokModels] = await Promise.all([
    getClaudeModels({ force, url: claudeModelsUrl, ttlMs: effectiveTtl }),
    loadAgy(),
    getCodexModelsWithMeta({ force, ttlMs: effectiveTtl }),
    getGrokModels({ force, ttlMs: effectiveTtl }),
  ]);

  return {
    defaults: DEFAULT_MODELS,
    providers: {
      claude: claudeModels.length > 0 ? claudeModels : CLAUDE_MODELS,
      agy: agyModels,
      codex: codexResult.models,
      grok: grokModels,
    },
    meta: codexResult.meta,
  };
}
