// Pilote par quota : décisions pures (testables) et réglage persistant.
import fsp from 'node:fs/promises';
import path from 'node:path';

export const PILOT_MODES = ['off', 'suggest', 'auto'];
export const PROVIDERS = ['claude', 'codex', 'agy', 'grok'];
export const PROVIDER_LABELS = { claude: 'Claude', codex: 'ChatGPT', agy: 'Gemini (AGY)', grok: 'Grok' };

// Le but est d'aller jusqu'au bout : un moteur n'est remplacé qu'à 0 %.
export const LIMIT_RE = /usage limit|rate.?limit|quota|limit reached|hit your .{0,20}limit|spending limit|RESOURCE_EXHAUSTED|insufficient_quota/i;

/** Pourcentages restants des fenêtres 5 h et 7 j, ou null si le quota est inconnu. */
export function quotaView(usage, provider, model = '') {
  if (!usage?.available) return null;
  const third = provider === 'agy' && /^(claude|gpt)/i.test(model);
  const read = (win) => (win && typeof win.usedPercent === 'number'
    ? {
      left: Math.max(0, 100 - win.usedPercent),
      resetsAt: win.resetsAt || null,
      timeLeft: win.timeRemainingPercent ?? null,
    }
    : null);
  const five = read(third ? usage.thirdPartyFiveHour : usage.fiveHour);
  const seven = read(third ? usage.thirdPartySevenDay : usage.sevenDay);
  if (!five && !seven) return null;
  return { five, seven, headroom: Math.min(five?.left ?? 100, seven?.left ?? 100) };
}

/** Moteur de remplacement si `provider` est épuisé, sinon null. */
export function suggestSwitch(usages, provider, model, providers = PROVIDERS) {
  const current = quotaView(usages[provider], provider, model);
  if (!current || current.headroom > 0) return null;
  const best = providers.filter((p) => p !== provider)
    .map((p) => ({ provider: p, view: quotaView(usages[p], p) }))
    .filter((c) => c.view && c.view.headroom > 0)
    .sort((a, b) => b.view.headroom - a.view.headroom)[0];
  return best ? { from: provider, to: best.provider, left: current.headroom, toLeft: best.view.headroom } : null;
}

/** Vrai si une étape a échoué faute de quota : compteur à bout, ou presque avec un message de limite. */
export function stoppedByQuota(usage, provider, model, logText = '') {
  const view = quotaView(usage, provider, model);
  if (!view) return false;
  return view.headroom <= 1 || (view.headroom <= 5 && LIMIT_RE.test(logText.slice(-3000)));
}

/** Quotas sur le point d'être remis à zéro avec des tokens restants, le plus urgent en premier. */
export function expiringQuotas(usages, nowMs = Date.now()) {
  const found = [];
  for (const provider of PROVIDERS) {
    const view = quotaView(usages[provider], provider);
    if (!view || view.headroom <= 0) continue;
    const { five, seven } = view;
    const remaining = (win) => (win?.resetsAt ? Date.parse(win.resetsAt) - nowMs : NaN);
    for (const [name, win, maxMs] of [['7d', seven, 24 * 3600_000], ['5h', five, 3600_000]]) {
      const ms = remaining(win);
      if (!(ms > 60_000 && ms <= maxMs)) continue;
      // Arrondi à 10 minutes : certaines API font varier l'heure de quelques secondes.
      const key = `${provider}:${name}:${Math.round(Date.parse(win.resetsAt) / 600_000)}`;
      found.push({ key, provider, window: name, left: win.left, minutes: Math.round(ms / 60_000) });
    }
  }
  return found.sort((a, b) => a.minutes - b.minutes);
}

/** Premier quota à exploiter : non ignoré, et dont le dernier cycle lancé a bien consommé quelque chose. */
export function nextExpiring(found, handled, launched) {
  // Sans ce second contrôle, un cycle qui ne consomme rien serait relancé en boucle.
  return found.find((f) => !handled.includes(f.key) && !(f.left >= launched[f.key])) || null;
}

export async function loadPilot(file, fallback = 'off') {
  try {
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    return {
      mode: PILOT_MODES.includes(data.mode) ? data.mode : fallback,
      keepAwake: data.keepAwake === true,
      lastRun: data.lastRun && typeof data.lastRun === 'object' ? data.lastRun : null,
      handled: Array.isArray(data.handled) ? data.handled : [],
      launched: data.launched && typeof data.launched === 'object' ? data.launched : {},
    };
  } catch {
    return { mode: fallback, keepAwake: false, lastRun: null, handled: [], launched: {} };
  }
}

// Une écriture à la fois par fichier, dans l'ordre des appels, puis remplacement d'un coup : une coupure laisse l'ancienne version.
const saves = new Map();
export function savePilot(file, settings) {
  const text = `${JSON.stringify({ ...settings, handled: settings.handled.slice(-50) }, null, 2)}\n`;
  const write = async () => {
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    try {
      await fsp.writeFile(tmp, text);
      await fsp.rename(tmp, file);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  };
  const done = (saves.get(file) ?? Promise.resolve()).then(write, write);
  saves.set(file, done);
  return done;
}
