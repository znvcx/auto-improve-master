// Résumé structuré d'une étape : objectif initial, atteinte (oui/non/partiellement/…), et raison éventuelle.

const GENERIC_NOTICE_RE = /^(?:Deuxième échec d'affilée|Troisième coupure d'affilée)\b/i;
const RAW_RESET_RE = /^git reset --hard\b/i;

function clip(text, max = 420) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Extrait la raison réelle d'un échec depuis le détail de l'étape et son journal. */
export function failureReason(step, logText = '') {
  const log = String(logText || '').replace(/\r/g, '');
  const last = [...log.matchAll(/^=== Résultat : [^\n=]+ ===[ \t]*$/gm)].at(-1);
  const resultLines = (last ? log.slice(last.index + last[0].length) : '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^Journal\s*:/.test(l) && !/^Commit créé sur /.test(l) && !/^Consommation\s*:/.test(l));
  const specificResultLine = resultLines.find((l) => !GENERIC_NOTICE_RE.test(l) && !RAW_RESET_RE.test(l));

  let base = (step?.detail || '').trim();
  if ((!base || GENERIC_NOTICE_RE.test(base) || RAW_RESET_RE.test(base)) && specificResultLine) {
    base = specificResultLine;
  }

  // Rejet de la contre-expertise : récupérer l'explication qui suit VERDICT: REJET.
  const rejectMatch = log.match(/^VERDICT\s*:\s*REJET[^\n]*\n([\s\S]*?)(?=\n\s*\n|\n(?:Correctif refusé conservé|Constats à publier|=== Résultat)\b|(?![\s\S]))/m);
  if (rejectMatch) {
    const explanation = clip(rejectMatch[1]);
    if (explanation) {
      return !base || /contre-expertise/i.test(base)
        ? `Refusé par la contre-expertise : ${explanation}`
        : `${base} — ${explanation}`;
    }
  }

  // Contre-expertise sans verdict : récupérer le diagnostic éventuel juste après « Contre-expertise par … ».
  if (/contre-expertise sans verdict/i.test(base)) {
    const diagMatch = log.match(/^Contre-expertise par [^\n]*\n([\s\S]*?)(?=\n\s*\n|\n(?:Correctif refusé conservé|Constats à publier|=== Résultat)\b|(?![\s\S]))/m);
    const diag = diagMatch ? clip(diagMatch[1], 280) : '';
    if (diag) return `${base} — ${diag}`;
  }

  // Échec de vérification / tests : récupérer le détail après « --- … en échec » ou les dernières lignes d'erreur.
  if (/en échec/i.test(base)) {
    const checkMatch = log.match(/^--- [^\n]*en échec[^\n]*\n([\s\S]{1,500})/m);
    if (checkMatch) {
      const firstErr = clip(checkMatch[1].split('\n').filter((l) => l.trim()).slice(0, 3).join(' '), 280);
      if (firstErr) return `${base} (${firstErr})`;
    }
  }

  // Repli si le détail est absent, générique ou un reset brut.
  if (!base || GENERIC_NOTICE_RE.test(base) || RAW_RESET_RE.test(base)) {
    const errLines = [...log.matchAll(/^(?:Erreur\s*:|\[avertissement\]\s*Correctif non conservé\s*:)\s*([^\n]+)/gm)];
    const lastErr = errLines.at(-1)?.[1]?.trim();
    if (lastErr && !/^git add -A\s*:?$/i.test(lastErr)) return lastErr;
  }

  return base || 'Échec sans détail enregistré.';
}

/** Détermine l'objectif initial d'une étape à partir de son journal, de son type ou d'une consigne connue. */
export function stepObjective(step, logText = '', { taskFocus = '' } = {}) {
  const log = String(logText || '').replace(/\r/g, '');
  const headSlice = log.slice(0, 2500);

  const objMatch = headSlice.match(/^Objectif\s*:\s*(.+)$/m);
  if (objMatch?.[1]?.trim()) return clip(objMatch[1].trim(), 240);

  const head = headSlice.match(/^=== .*: ((?:tâche|sous-agent) \d+\/\d+|issue #\d+) ===\s*\n\[([^\]\n]*)\] ([^\n]*)/m);
  if (head) {
    const issue = head[1].match(/#(\d+)/)?.[1];
    const title = head[3].replace(/\s*\(zone sensible[^)]*\)\s*$/, '').trim();
    if (issue) return clip(`Résoudre l’issue #${issue} : ${title}`, 240);
    if (taskFocus) return clip(`${title} — ${taskFocus}`, 240);
    if (title) return clip(title, 240);
  }

  if (taskFocus) return clip(taskFocus, 240);

  const kind = step?.kind;
  if (kind === 'issue') {
    return step?.issueNumber
      ? `Résoudre l’issue GitHub #${step.issueNumber}`
      : (step?.label || 'Résoudre une issue GitHub');
  }
  if (kind === 'issues') return 'Corriger une issue GitHub ouverte (auto-improve)';
  if (kind === 'prs') {
    return step?.prFix
      ? `Corriger la Pull Request #${step.prFix}`
      : 'Analyser les Pull Requests ouvertes sur GitHub';
  }
  if (kind === 'deploy') return 'Déployer le projet en production';
  if (kind === 'wrapup') return 'Vérifier, synchroniser Git et clôturer la journée';
  if (kind === 'vitrine') return `${step?.label || 'Mettre à jour la vitrine'} : ${step?.projectName || ''}`.trim();
  if (kind === 'retry') return 'Retenter un correctif précédemment refusé';
  if (kind === 'cure') return step?.label || 'Cure du projet';
  if (kind === 'task') return step?.label || 'Exécuter un sous-agent ciblé';
  if (kind === 'catalog') return 'Exécuter une passe d’amélioration du catalogue';
  return step?.label || 'Exécuter l’étape';
}

const NO_CHANGE_OUTCOMES = new Set(['rien à faire', 'aucun changement', 'inchangé', 'déjà fait', 'aucune issue']);
const YES_OUTCOMES = new Set(['commit', 'déployé', 'constats', 'terminé', 'ok', 'fusionné', 'revue effectuée', 'simulation']);

/**
 * Construit le résumé structuré d'une étape :
 * { objective, achieved, achievedLabel, reason }
 *
 * `achieved` : 'yes' | 'no' | 'partial' | 'none' | 'skipped' | 'running' | 'pending'
 */
export function buildStepSummary(step, logText = '', options = {}) {
  const objective = stepObjective(step, logText, options);
  const status = step?.status || 'pending';
  const outcome = String(step?.outcome || '').trim().toLowerCase();
  const detail = String(step?.detail || '').trim();

  if (status === 'pending') {
    return { objective, achieved: 'pending', achievedLabel: 'En attente', reason: '' };
  }
  if (status === 'running') {
    return { objective, achieved: 'running', achievedLabel: 'En cours', reason: '' };
  }
  if (status === 'skipped') {
    return {
      objective,
      achieved: 'skipped',
      achievedLabel: 'Ignoré',
      reason: detail || 'Étape ignorée avant exécution.',
    };
  }
  if (status === 'failed' || outcome === 'échec' || outcome === 'interrompu') {
    return {
      objective,
      achieved: 'no',
      achievedLabel: 'Non',
      reason: failureReason(step, logText),
    };
  }
  if (outcome === 'partiel') {
    return {
      objective,
      achieved: 'partial',
      achievedLabel: 'Partiellement',
      reason: detail || 'Seule une partie de l’objectif a été réalisée.',
    };
  }
  if (NO_CHANGE_OUTCOMES.has(outcome)) {
    return {
      objective,
      achieved: 'none',
      achievedLabel: 'Sans changement',
      reason: detail || (outcome === 'rien à faire' ? 'Rien à traiter.' : 'Aucune modification retenue.'),
    };
  }
  if (outcome === 'simulation') {
    return { objective, achieved: 'yes', achievedLabel: 'Oui (simulation)', reason: '' };
  }
  if (status === 'done' || YES_OUTCOMES.has(outcome)) {
    return { objective, achieved: 'yes', achievedLabel: 'Oui', reason: '' };
  }
  return {
    objective,
    achieved: 'none',
    achievedLabel: outcome ? outcome : 'Inconnu',
    reason: detail || '',
  };
}
