import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseCodexModelMetadata } from '../lib/codex.mjs';
import {
  buildModelCardPrompt,
  buildModelDescriptions,
  formatContextLength,
  formatModalities,
  generateAndSaveModelCard,
  inferSizeFromPrice,
  loadModelCatalog,
  matchCatalogEntry,
  normalizeModelKey,
  parseModelCardAiResponse,
  parseRouterCatalog,
} from '../lib/model-descriptions.mjs';

test('model-descriptions : normalisation et correspondance OpenRouter', () => {
  assert.equal(normalizeModelKey('gpt-6.3-astra:high'), 'gpt-6.3-astra');
  assert.equal(normalizeModelKey('gemini-helium-xhigh'), 'gemini-helium');
  assert.equal(normalizeModelKey('gpt-6.3-astra:persistent'), 'gpt-6.3-astra');

  const catalog = parseRouterCatalog({
    data: [
      { id: '~google/gemini-helium-latest', description: 'alias ignore' },
      { id: 'google/gemini-helium:batch', description: 'batch ignore' },
      {
        id: 'google/gemini-helium',
        name: 'Google: Gemini Helium',
        description: 'Fast model [docs](https://openrouter.ai/google/gemini-helium).',
        context_length: 1048576,
        architecture: { input_modalities: ['text', 'image', 'audio'] },
        pricing: { prompt: '0.0000015', completion: '0.0000075' },
        supported_parameters: ['reasoning'],
      },
      {
        id: 'anthropic/claude-sonnet-5.5',
        name: 'Anthropic: Claude Sonnet 5.5',
        description: 'Balanced Sonnet model.',
        context_length: 1000000,
        pricing: { prompt: '0.000002', completion: '0.00001' },
      },
    ],
  });

  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].description, 'Fast model docs.');

  assert.equal(matchCatalogEntry('gemini-helium-medium', catalog)?.id, 'google/gemini-helium');
  assert.equal(matchCatalogEntry('claude-sonnet-5-5-high', catalog)?.id, 'anthropic/claude-sonnet-5.5');
  assert.equal(matchCatalogEntry('sonnet', catalog)?.id, 'anthropic/claude-sonnet-5.5');
  assert.equal(matchCatalogEntry('modele-inexistant', catalog), null);
});

test('model-descriptions : formatage des specs et métadonnées natives Codex', () => {
  assert.equal(inferSizeFromPrice('0.0000002'), 'Petit modèle');
  assert.equal(inferSizeFromPrice('0.0000015'), 'Modèle léger');
  assert.equal(inferSizeFromPrice('0.0000025'), 'Modèle moyen');
  assert.equal(inferSizeFromPrice('0.000008'), 'Gros modèle');
  assert.equal(formatContextLength(1048576), '1 M tokens');
  assert.equal(formatContextLength(200000), '200 k tokens');
  assert.equal(formatModalities(['text', 'image', 'file']), 'texte, images, PDF/fichiers');

  const nativeMeta = parseCodexModelMetadata({
    data: [
      {
        model: 'gpt-6.3-astra',
        displayName: 'GPT-6.3-Astra',
        description: 'Most capable model.',
        defaultReasoningEffort: 'low',
        inputModalities: ['text', 'image'],
        supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }],
        isDefault: true,
      },
      { model: 'hidden-model', hidden: true },
    ],
  });

  assert.equal(Object.keys(nativeMeta).length, 1);
  assert.equal(nativeMeta['gpt-6.3-astra'].description, 'Most capable model.');
  assert.equal(nativeMeta['gpt-6.3-astra'].effortDescriptions.low, 'Fast');

  const descriptions = buildModelDescriptions({
    models: { codex: [{ id: 'gpt-6.3-astra:high', label: 'GPT-6.3-Astra (High)' }] },
    nativeMeta,
    catalogEntries: [],
    savedCards: {},
  });
  assert.equal(descriptions['gpt-6.3-astra'].rawDescription, 'Most capable model.');
  assert.equal(descriptions['gpt-6.3-astra'].specs.modalities, 'texte, images');
});

test('model-descriptions : cache catalogue disque et repli hors-ligne', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-model-cat-'));
  const cacheFile = path.join(dir, 'catalog.json');
  let calls = 0;

  try {
    const fetchOk = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'google/gemini-helium', description: 'Helium desc', context_length: 1000000 }],
        }),
      };
    };

    const first = await loadModelCatalog({ url: 'https://example.test/models', ttlHours: 24, cacheFile, fetchImpl: fetchOk, nowMs: 1_000 });
    assert.equal(first.source, 'remote');
    assert.equal(first.entries.length, 1);
    assert.equal(calls, 1);

    const second = await loadModelCatalog({ url: 'https://example.test/models', ttlHours: 24, cacheFile, fetchImpl: fetchOk, nowMs: 2_000 });
    assert.equal(second.source, 'cache');
    assert.equal(calls, 1);

    const fetchFail = async () => { throw new Error('offline'); };
    const stale = await loadModelCatalog({
      url: 'https://example.test/models',
      ttlHours: 1,
      cacheFile,
      fetchImpl: fetchFail,
      nowMs: 1_000 + 2 * 3_600_000,
    });
    assert.equal(stale.source, 'stale-cache');
    assert.equal(stale.entries[0].id, 'google/gemini-helium');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('model-descriptions : génération de fiche IA strictement ancrée dans la source et persistée', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-model-cards-'));
  const cacheFile = path.join(dir, 'cards.json');
  try {
    const prompt = buildModelCardPrompt({
      id: 'gemini-helium',
      label: 'Gemini Helium',
      rawDescription: 'Successor to Gemini Hydrogen.',
      specs: { context: '1 M tokens', modalities: 'texte, images' },
      sourceLabel: 'OpenRouter',
    });
    assert.ok(prompt.includes('UNIQUEMENT sur les faits fournis'));
    assert.ok(prompt.includes('Successor to Gemini Hydrogen.'));

    const card = parseModelCardAiResponse('```json\n{"domain":"Code","strengths":"Rapide","limits":"Non précisé","size":"Moyen","thinking":"Oui","load":"Courant","speed":"Rapide"}\n```');
    assert.equal(card.domain, 'Code');
    assert.throws(() => parseModelCardAiResponse('{"domain":"seul"}'));

    const saved = await generateAndSaveModelCard({
      id: 'gemini-helium-high',
      label: 'Gemini Helium (High)',
      provider: 'claude',
      descriptionEntry: {
        rawDescription: 'Successor to Gemini Hydrogen.',
        sourceLabel: 'OpenRouter',
        specs: { context: '1 M tokens' },
      },
      cacheFile,
      runAiImpl: async () => JSON.stringify({
        domain: 'Code et agents',
        strengths: 'Successeur de Gemini Hydrogen.',
        limits: 'Non précisé par la source.',
        size: 'Modèle léger',
        thinking: 'Oui',
        load: 'Tâches courantes',
        speed: 'Rapide',
      }),
    });

    assert.equal(saved.key, 'gemini-helium');
    assert.equal(saved.sourceLabel, 'Fiche auto · OpenRouter');
    assert.ok(fs.existsSync(cacheFile));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
