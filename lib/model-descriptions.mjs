// Résolution dynamique et pérenne des fiches de description des modèles IA.
// Priorité :
// 1. Fiches traduites/structurées en français déjà mises en cache (.auto-improve/model-cards-cache.json).
// 2. Descriptions natives renvoyées par les API des moteurs (ex. Codex `model/list`).
// 3. Registre public de routeur de modèles (ex. OpenRouter `/api/v1/models`) avec cache disque.
// 4. Synthèse française optionnelle par un moteur IA en s'appuyant sur la description réelle du routeur/API.
import fs from 'node:fs';
import path from 'node:path';
import { invokeReadOnlyAI } from './subagents.mjs';
import { DEFAULT_MODELS } from './agy-usage.mjs';

const CATALOG_TIMEOUT_MS = 10_000;
const CARD_FIELDS = ['domain', 'strengths', 'limits', 'size', 'thinking', 'load', 'speed'];

const MODALITY_LABELS = {
  text: 'texte',
  image: 'images',
  audio: 'audio',
  video: 'vidéo',
  file: 'PDF/fichiers',
};

/** Normalise un identifiant de modèle en retirant le suffixe d'effort et le préfixe fournisseur. */
export function normalizeModelKey(id) {
  return String(id || '')
    .trim()
    .toLowerCase()
    .replace(/:[a-z0-9._-]+$/i, '')
    .replace(/-(low|medium|high|xhigh|max|ultra|persistent)$/i, '');
}

function stripProviderPrefix(slug) {
  const s = String(slug || '').trim().toLowerCase();
  const slash = s.indexOf('/');
  return slash >= 0 ? s.slice(slash + 1) : s;
}

function slugCanonical(slug) {
  return stripProviderPrefix(slug)
    .replace(/:[a-z0-9._-]+$/i, '')
    .replace(/-(low|medium|high|xhigh|max|ultra|persistent)$/i, '')
    .replace(/\./g, '-');
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/** Déduit une gamme indicative à partir du tarif d'entrée ($ / million de tokens). */
export function inferSizeFromPrice(promptPricePerToken) {
  const n = Number(promptPricePerToken);
  if (!Number.isFinite(n) || n <= 0) return '';
  const perM = n * 1_000_000;
  if (perM < 0.4) return 'Petit modèle';
  if (perM < 1.8) return 'Modèle léger';
  if (perM < 3.5) return 'Modèle moyen';
  if (perM < 10) return 'Gros modèle';
  return 'Très gros modèle';
}

export function formatContextLength(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) {
    const m = Math.round((n / 1_000_000) * 10) / 10;
    return `${String(m).replace('.', ',')} M tokens`;
  }
  return `${Math.round(n / 1_000)} k tokens`;
}

export function formatModalities(modalities) {
  if (!Array.isArray(modalities) || modalities.length === 0) return '';
  return [...new Set(modalities.map((m) => MODALITY_LABELS[String(m).toLowerCase()] || String(m)))].join(', ');
}

function formatPricePerM(promptPrice, completionPrice) {
  const p = Number(promptPrice);
  const c = Number(completionPrice);
  if (!Number.isFinite(p) || p < 0) return '';
  const fmt = (v) => {
    const perM = v * 1_000_000;
    if (perM >= 10) return `${perM.toFixed(0)}`;
    if (perM >= 1) return `${perM.toFixed(2).replace(/\.00$/, '').replace('.', ',')}`;
    return `${perM.toFixed(3).replace(/0+$/, '').replace('.', ',')}`;
  };
  if (Number.isFinite(c) && c >= 0) return `${fmt(p)} / ${fmt(c)} $ / M tokens`;
  return `${fmt(p)} $ / M tokens`;
}

/** Nettoie la description brute (retire les liens markdown OpenRouter). */
function cleanDescription(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extrait et normalise les entrées utiles d'un JSON compatible OpenRouter `{ data: [...] }`. */
export function parseRouterCatalog(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const entries = [];
  for (const item of list) {
    const id = String(item?.id || '').trim();
    if (!id || id.startsWith('~') || /:batch$/i.test(id)) continue;
    const desc = cleanDescription(item.description);
    const inputModalities = Array.isArray(item.architecture?.input_modalities)
      ? item.architecture.input_modalities.filter(Boolean)
      : [];
    const promptPrice = item.pricing?.prompt ?? null;
    const completionPrice = item.pricing?.completion ?? null;
    const reasoning = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.includes('reasoning')
      : null;

    entries.push({
      id,
      canonical: slugCanonical(id),
      name: String(item.name || id).trim(),
      description: desc,
      contextLength: Number.isFinite(Number(item.context_length)) ? Number(item.context_length) : null,
      inputModalities,
      promptPrice,
      completionPrice,
      reasoning,
    });
  }
  return entries;
}

/** Trouve l'entrée du catalogue routeur correspondant le mieux à un identifiant local. */
export function matchCatalogEntry(modelId, catalogEntries) {
  if (!Array.isArray(catalogEntries) || catalogEntries.length === 0) return null;
  const key = normalizeModelKey(modelId);
  if (!key) return null;
  const target = slugCanonical(key);

  // 1. Correspondance exacte (après normalisation des points/tirets et retrait du préfixe fournisseur).
  const exact = catalogEntries.find((e) => e.canonical === target || stripProviderPrefix(e.id) === key);
  if (exact) return exact;

  // 2. Alias courts de Claude CLI (`sonnet`, `opus`, `haiku`) : prend l'entrée la plus récente.
  if (key === 'sonnet' || key === 'opus' || key === 'haiku') {
    const pattern = new RegExp(`^anthropic/claude-${key}(?:-|$)`, 'i');
    const candidates = catalogEntries.filter((e) => pattern.test(e.id));
    if (candidates.length > 0) {
      return candidates.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0];
    }
  }

  return null;
}

/** Charge le catalogue depuis le cache disque ou l'URL configurée (avec repli sur cache périmé). */
export async function loadModelCatalog({
  url = 'https://openrouter.ai/api/v1/models',
  ttlHours = 24,
  cacheFile,
  force = false,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
} = {}) {
  const ttlMs = Math.max(1, Number(ttlHours) || 24) * 3_600_000;
  const cached = cacheFile ? readJsonSafe(cacheFile, null) : null;
  const sameUrl = cached?.url === url && Array.isArray(cached?.entries);

  if (!force && sameUrl && Number.isFinite(cached.fetchedAtMs) && nowMs - cached.fetchedAtMs < ttlMs) {
    return { entries: cached.entries, source: 'cache', fetchedAt: cached.fetchedAt };
  }

  if (!url || typeof fetchImpl !== 'function') {
    return { entries: sameUrl ? cached.entries : [], source: sameUrl ? 'stale-cache' : 'none', fetchedAt: cached?.fetchedAt || null };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    const entries = parseRouterCatalog(payload);
    const fetchedAt = new Date(nowMs).toISOString();
    if (cacheFile && entries.length > 0) {
      writeJsonAtomic(cacheFile, { url, fetchedAt, fetchedAtMs: nowMs, entries });
    }
    return { entries, source: 'remote', fetchedAt };
  } catch (err) {
    return {
      entries: sameUrl ? cached.entries : [],
      source: sameUrl ? 'stale-cache' : 'error',
      error: err?.message || String(err),
      fetchedAt: cached?.fetchedAt || null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function loadSavedModelCards(cacheFile) {
  const data = cacheFile ? readJsonSafe(cacheFile, null) : null;
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export function saveModelCard(cacheFile, modelKey, card) {
  if (!cacheFile) return;
  const current = loadSavedModelCards(cacheFile);
  current[modelKey] = card;
  writeJsonAtomic(cacheFile, current);
}

/**
 * Construit une carte enrichie par modèle (indexée par identifiant de base normalisé).
 * Combine API native (Codex), catalogue routeur (OpenRouter) et fiches françaises en cache.
 */
export function buildModelDescriptions({ models = [], nativeMeta = {}, catalogEntries = [], savedCards = {} } = {}) {
  const descriptions = {};
  const keys = new Set();

  for (const list of Object.values(models || {})) {
    for (const m of Array.isArray(list) ? list : []) {
      const key = normalizeModelKey(m?.id);
      if (key) keys.add(key);
    }
  }
  for (const key of Object.keys(nativeMeta || {})) {
    if (key) keys.add(normalizeModelKey(key));
  }

  for (const key of keys) {
    const native = nativeMeta?.[key] || null;
    const router = matchCatalogEntry(key, catalogEntries);
    const saved = savedCards?.[key] || null;

    if (!native && !router && !saved) continue;

    const specs = {};
    const context = router?.contextLength ? formatContextLength(router.contextLength) : '';
    const modalities = formatModalities(
      (router?.inputModalities?.length ? router.inputModalities : native?.inputModalities) || [],
    );
    const price = router ? formatPricePerM(router.promptPrice, router.completionPrice) : '';
    const inferredSize = router ? inferSizeFromPrice(router.promptPrice) : '';

    if (context) specs.context = context;
    if (modalities) specs.modalities = modalities;
    if (price) specs.price = price;
    if (inferredSize) specs.size = inferredSize;
    if (native?.supportedEfforts?.length) specs.efforts = native.supportedEfforts;
    if (native?.effortDescriptions && Object.keys(native.effortDescriptions).length > 0) {
      specs.effortDescriptions = native.effortDescriptions;
    }
    if (typeof router?.reasoning === 'boolean') specs.reasoning = router.reasoning;

    const sourceParts = [];
    if (native) sourceParts.push(native.sourceLabel || 'API native');
    if (router) sourceParts.push('OpenRouter');

    descriptions[key] = {
      key,
      source: saved ? saved.source || 'ai-card' : (native ? 'native' : 'router'),
      sourceLabel: saved
        ? saved.sourceLabel || `Fiche auto${sourceParts.length ? ` · ${sourceParts.join(' + ')}` : ''}`
        : (sourceParts.join(' + ') || 'Inconnu'),
      rawDescription: (router?.description || native?.description || '').trim(),
      routerId: router?.id || null,
      specs,
      card: saved?.card || null,
      updatedAt: saved?.updatedAt || null,
    };
  }

  return descriptions;
}

/** Construit une consigne stricte pour traduire/structurer une fiche à partir des faits fournis. */
export function buildModelCardPrompt({ id, label, rawDescription, specs = {}, sourceLabel = '' }) {
  const facts = {
    id,
    nom: label || id,
    source: sourceLabel || 'inconnue',
    description_originale: rawDescription || '',
    contexte: specs.context || '',
    modalites: specs.modalities || '',
    tarif: specs.price || '',
    gamme_estimee: specs.size || '',
    reflexion: typeof specs.reasoning === 'boolean' ? (specs.reasoning ? 'Oui' : 'Non') : '',
    efforts_supportes: Array.isArray(specs.efforts) ? specs.efforts.join(', ') : '',
  };

  return [
    'Tu es un assistant technique qui rédige une fiche concise en français pour un sélecteur de modèles IA.',
    'RÈGLE STRICTE : appuie-toi UNIQUEMENT sur les faits fournis dans le JSON ci-dessous (ne jamais inventer de performances, de date ou de capacités absentes).',
    'Si une information manque vraiment, indique-la sobrement (ex. « Non précisé par la source »).',
    'Réponds UNIQUEMENT par un objet JSON valide, sans bloc markdown, avec exactement ces 7 clés :',
    '{"domain":"...","strengths":"...","limits":"...","size":"...","thinking":"...","load":"...","speed":"..."}',
    'Chaque valeur doit tenir en une phrase courte et claire en français.',
    `Données source : ${JSON.stringify(facts)}`,
  ].join('\n');
}

function sanitizeCardValue(val) {
  return String(val ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

/** Parse et valide le JSON retourné par l'IA pour une fiche de modèle. */
export function parseModelCardAiResponse(rawText) {
  const text = String(rawText || '').trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Réponse IA invalide : objet JSON introuvable.');
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    throw new Error('Réponse IA invalide : JSON illisible.');
  }
  const card = {};
  for (const field of CARD_FIELDS) {
    const val = sanitizeCardValue(parsed?.[field]);
    if (!val) throw new Error(`Champ manquant dans la fiche IA : ${field}.`);
    card[field] = val;
  }
  return card;
}

/** Génère et persiste une fiche française en s'appuyant sur la description du routeur/API. */
export async function generateAndSaveModelCard({
  id,
  label,
  provider = 'claude',
  model,
  descriptionEntry,
  cacheFile,
  cwd = process.cwd(),
  runAiImpl = invokeReadOnlyAI,
  nowMs = Date.now(),
}) {
  const key = normalizeModelKey(id);
  if (!key) throw new Error('Identifiant de modèle invalide.');

  const selectedProvider = ['claude', 'agy', 'codex'].includes(provider) ? provider : 'claude';
  const selectedModel = String(model || DEFAULT_MODELS[selectedProvider] || DEFAULT_MODELS.claude).trim();
  const rawDescription = descriptionEntry?.rawDescription || '';
  const specs = descriptionEntry?.specs || {};
  const sourceLabel = descriptionEntry?.sourceLabel || '';

  const prompt = buildModelCardPrompt({ id: key, label, rawDescription, specs, sourceLabel });
  const rawOutput = await runAiImpl({
    cwd,
    provider: selectedProvider,
    model: selectedModel,
    prompt,
  });

  const card = parseModelCardAiResponse(rawOutput);
  const record = {
    source: 'ai-card',
    sourceLabel: sourceLabel ? `Fiche auto · ${sourceLabel}` : `Fiche auto · ${selectedProvider}`,
    card,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (cacheFile) saveModelCard(cacheFile, key, record);
  return { key, ...record };
}
