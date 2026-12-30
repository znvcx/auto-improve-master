// Banc d'essai et auto-évolution : la notation, sans appeler d'IA.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { judge, parseArgs, prepare, runBench, scoreOf } from '../scripts/banc.mjs';
import { wins } from '../scripts/evoluer.mjs';

const CASE = path.join(import.meta.dirname, '..', 'banc', 'boutique');

test('banc : au départ tous les défauts sont là et rien d’autre n’est cassé', () => {
  const verdict = judge(CASE, CASE);
  assert.equal(Object.keys(verdict.defauts).length, 12);
  assert.ok(Object.values(verdict.defauts).every((ok) => !ok));
  assert.deepEqual(verdict.casses, []);
  assert.equal(scoreOf(verdict), 0);
  assert.equal(scoreOf({ defauts: { a: true, b: true, c: false }, casses: ['x'] }), 0);
});

test('banc : la copie jetable ne contient aucune vérification cachée', (t) => {
  const dir = prepare(CASE);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith('.git'));
  assert.ok(files.includes('PROJET.md'));
  assert.ok(!files.some((f) => /verif/.test(f)));
});

test('banc : options contrôlées', async () => {
  assert.deepEqual(parseArgs(['--provider', 'codex', '--agents', '2', '--garder']), { provider: 'codex', agents: 2, garder: true });
  assert.throws(() => parseArgs(['--inconnue']), /Option inconnue/);
  await assert.rejects(runBench({ projet: '../..' }), /invalide/);
});

test('évolution : adoptée seulement si elle corrige plus sans casser davantage', () => {
  const r = (score, casses = [], quota = false) => ({ score, casses, quota });
  assert.equal(wins([r(9), r(9)], [r(8), r(9)]), true);
  assert.equal(wins([r(8)], [r(8)]), false);
  assert.equal(wins([r(9, ['x'])], [r(8)]), false);
  assert.equal(wins([r(9, [], true)], [r(8)]), false);
});
