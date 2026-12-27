/* IA conseillée : celle qui a le plus de tokens sur 7 jours au regard du temps avant remise à zéro. */

/** Rapport « % de tokens restants / % de temps restant » : 2 = deux fois plus de tokens que de temps. Sans échéance, le temps compte pour 100 %. */
globalThis.paceRatio = (tokens, remMs, periodMs) => tokens / 100 / (remMs === null ? 1 : Math.max(0.01, remMs / periodMs));

/**
 * `candidates` : [{ key, windows: [fenêtre 5 h, fenêtre 7 j] }].
 * Seule la fenêtre hebdomadaire classe les IA : « % de tokens restants / % de temps restant ».
 * La fenêtre de 5 heures ne sert qu'à écarter une IA bloquée. Retourne { key, tokens, remMs } ou null.
 */
globalThis.recommendEngine = (candidates, nowMs = Date.now()) => {
  let best = null;
  for (const { key, windows: [short, week] } of candidates) {
    if (!week || typeof week.usedPercent !== 'number' || week.usedPercent >= 100) continue;
    const shortReset = short?.resetsAt ? Date.parse(short.resetsAt) : NaN;
    if (short?.usedPercent >= 100 && !(shortReset <= nowMs)) continue;

    const tokens = Math.min(100, 100 - week.usedPercent);
    const ms = week.resetsAt ? Date.parse(week.resetsAt) - nowMs : NaN;
    // Fenêtre non entamée ou déjà remise à zéro : aucune urgence.
    const remMs = ms > 0 && week.periodMs > 0 ? Math.min(ms, week.periodMs) : null;
    const score = paceRatio(tokens, remMs, week.periodMs);
    if (!best || score > best.score) best = { key, tokens: Math.round(tokens), remMs, score };
  }
  return best;
};
