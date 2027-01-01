// Évaluation IA des causes d'échec d'une passe : échec normal vs structurel / évitable.
import { DEFAULT_MODELS } from './agy-usage.mjs';
import { runAsync } from './exec.mjs';
import { parseIssueNumberFromUrl, sanitizeIssueLabel } from './idea.mjs';
import { buildStepSummary } from './step-summary.mjs';
import { invokeReadOnlyAI } from './subagents.mjs';

const MAX_LOG_EXCERPT = 6000;
const SKIP_OUTCOMES = new Set(['interrompu', 'annulé', 'quota épuisé', 'plafond atteint', 'étape passée', 'simulation']);

function clip(text, max = 400) {
  const s = String(text || '').replace(/\r/g, '').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Détermine si une étape terminée mérite une évaluation IA d'échec. */
export function shouldAnalyzeFailure(step) {
  if (!step || step.status !== 'failed') return false;
  if (step.dryRun || step.skipRequested) return false;
  const outcome = String(step.outcome || '').trim().toLowerCase();
  if (SKIP_OUTCOMES.has(outcome)) return false;
  return true;
}

/** Construit la consigne d'analyse d'un échec de passe. */
export function buildFailureAnalysisPrompt({ step, logText = '', summary = null }) {
  const resolved = summary || buildStepSummary(step, logText);
  const log = String(logText || '').replace(/\r/g, '');
  const excerpt = log.length > MAX_LOG_EXCERPT
    ? `[... tronqué ...]\n${log.slice(-MAX_LOG_EXCERPT)}`
    : log;

  return `Tu analyses l’échec d’une passe d’amélioration automatique dans Auto-Improve Master (AIM).

Objectif de l’étape : ${resolved.objective || step?.label || '(inconnu)'}
Type : ${step?.kind || '(inconnu)'}
Résultat : ${step?.outcome || 'échec'}
Détail brut : ${step?.detail || '(aucun)'}
Raison extraite : ${resolved.reason || '(aucune)'}

Extrait de fin de journal :
\`\`\`
${excerpt || '(journal vide)'}
\`\`\`

Détermine si cet échec est :
- "normal" : un échec ponctuel ou attendu (ex. bug complexe nécessitant une intervention humaine, conflit fonctionnel, test réellement cassé dans la tâche, ambiguïté métier).
- "structural" : un échec qui aurait pu être évité par une correction structurelle d’AIM, de ses règles, de ses prompts, de ses garde-fous, de sa configuration ou de l’environnement (ex. commande/sandbox mal configurée, délai trop court, plafond de lignes/fichiers inadapté, contre-expertise trop stricte ou bloquée, mauvaise détection du projet, boucle inutile, erreur d’outil récurrente).

Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant ni après) :
{
  "classification": "normal" | "structural",
  "avoidable": true | false,
  "cause": "Explication concise en français de la cause réelle (max 300 caractères).",
  "recommendation": "Action concrète recommandée pour éviter que cela ne se reproduise (max 400 caractères).",
  "suggestedIssueTitle": "Titre court d’issue GitHub si structural, sinon chaîne vide.",
  "suggestedIssueBody": "Description Markdown concise si structural (cause, impact, piste de correction), sinon chaîne vide."
}`;
}

/** Dernier objet JSON complet d'un texte : les commandes ou extraits cités avant la réponse contiennent souvent des accolades. */
export function lastJsonObject(text) {
  const source = String(text || '');
  let found = null;
  for (let start = source.indexOf('{'); start >= 0; start = source.indexOf('{', start + 1)) {
    let depth = 0;
    let quoted = false;
    for (let i = start; i < source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c === '\\') i += 1;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{') depth += 1;
      else if (c === '}' && --depth === 0) {
        try {
          found = JSON.parse(source.slice(start, i + 1));
          start = i;
        } catch { /* pas du JSON : on repart de l'accolade suivante */ }
        break;
      }
    }
  }
  return found;
}

/** Parse et valide la réponse JSON brute de l'IA. */
export function parseFailureAnalysisResponse(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('L’IA n’a renvoyé aucune analyse.');

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('Réponse d’analyse invalide (objet JSON introuvable).');
  }

  let parsed;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch (err) {
    throw new Error(`JSON d’analyse invalide : ${err.message}`);
  }

  const rawClass = String(parsed?.classification || '').trim().toLowerCase();
  const classification = rawClass === 'structural' || rawClass === 'structurel'
    ? 'structural'
    : (rawClass === 'normal' ? 'normal' : 'unknown');
  const avoidable = typeof parsed?.avoidable === 'boolean'
    ? parsed.avoidable
    : classification === 'structural';

  return {
    classification,
    avoidable,
    cause: clip(parsed?.cause || 'Cause non précisée.', 300),
    recommendation: clip(parsed?.recommendation || '', 400),
    suggestedIssueTitle: classification === 'structural'
      ? clip(parsed?.suggestedIssueTitle || '', 120)
      : '',
    suggestedIssueBody: classification === 'structural'
      ? clip(parsed?.suggestedIssueBody || '', 2000)
      : '',
    analyzedAt: new Date().toISOString(),
  };
}

/** Analyse un échec de passe avec l'IA en lecture seule, sans jamais bloquer le cycle. */
export async function analyzeStepFailure({
  step,
  logText = '',
  projectPath,
  provider,
  model,
  timeoutMs = 90_000,
  aiRunner = invokeReadOnlyAI,
} = {}) {
  const selectedProvider = Object.hasOwn(DEFAULT_MODELS, provider)
    ? provider
    : (Object.hasOwn(DEFAULT_MODELS, step?.provider) ? step.provider : 'claude');
  const selectedModel = String(model || (selectedProvider === step?.provider ? step?.model : '') || DEFAULT_MODELS[selectedProvider]).trim();
  const prompt = buildFailureAnalysisPrompt({ step, logText });
  const effectiveTimeout = Math.max(15_000, Math.min(300_000, Number(timeoutMs) || 90_000));

  let timer;
  try {
    const raw = await Promise.race([
      aiRunner({ cwd: projectPath, provider: selectedProvider, model: selectedModel, prompt }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Délai dépassé lors de l’analyse de l’échec.')), effectiveTimeout);
      }),
    ]);
    const analysis = parseFailureAnalysisResponse(raw);
    return {
      ...analysis,
      provider: selectedProvider,
      model: selectedModel,
    };
  } catch (err) {
    return {
      classification: 'unknown',
      avoidable: false,
      cause: '',
      recommendation: '',
      suggestedIssueTitle: '',
      suggestedIssueBody: '',
      provider: selectedProvider,
      model: selectedModel,
      error: clip(err?.message || 'Analyse impossible.', 240),
      analyzedAt: new Date().toISOString(),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Construit le titre et le corps Markdown d'une issue GitHub depuis une analyse d'échec. */
export function buildFailureIssuePayload(step, analysis) {
  const fallbackTitle = `Échec structurel : ${step?.label || step?.kind || 'passe AIM'}`;
  const title = clip(analysis?.suggestedIssueTitle || fallbackTitle, 120);
  const lines = [
    analysis?.suggestedIssueBody || `Une passe a échoué pour une cause jugée structurelle / évitable.`,
    '',
    '### Détails de la passe',
    `- **Étape** : ${step?.label || step?.id || '(inconnue)'}`,
    `- **Type** : ${step?.kind || '(inconnu)'}`,
    `- **Moteur** : ${step?.provider || '(inconnu)'}${step?.model ? ` (${step.model})` : ''}`,
    `- **Cause identifiée** : ${analysis?.cause || '(non précisée)'}`,
  ];
  if (analysis?.recommendation) {
    lines.push(`- **Piste de correction** : ${analysis.recommendation}`);
  }
  return { title, body: lines.join('\n') };
}

/** Crée une issue GitHub à partir d'une évaluation d'échec structurel. */
export async function createFailureIssue({
  projectPath,
  step,
  analysis,
  label = 'source:auto-improve',
  runner = runAsync,
} = {}) {
  const { title, body } = buildFailureIssuePayload(step, analysis);
  const safeLabel = sanitizeIssueLabel(label);
  const res = await runner(
    'gh',
    ['issue', 'create', '--title', title, '--body', body, '--label', safeLabel],
    projectPath,
    { timeoutMs: 20_000 },
  );
  if (res.status !== 0) {
    return { error: clip(res.stderr || res.stdout || `gh issue create a échoué (code ${res.status})`, 240) };
  }
  const url = String(res.stdout || '').trim().split(/\r?\n/).pop()?.trim() || '';
  const number = parseIssueNumberFromUrl(url);
  return { url, number, title };
}
