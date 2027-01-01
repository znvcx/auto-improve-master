// Isolation du moteur, gardien des comportements et plafond de tokens.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildQueue, cureStepBudget, cureTokensLeft, freshTokens, parseStepOutcome, redoStep } from '../lib/queue.mjs';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
// Le plafond est corrigé, mais la valeur est aussi arrondie : un écart sans rapport avec le défaut.
const DRIFT = 'export function plafonner(n, max) {\n  if (n > max) return max;\n  return Math.round(n);\n}\n';
const CAUGHT = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('décimales gardées', () => assert.equal(plafonner(1.5, 5), 1.5));\n";
const HARMLESS = CAUGHT.replaceAll('1.5', '2');
const engine = (ecarts, author) => `if (prompt.includes('GARDIEN DES COMPORTEMENTS')) json({ ecarts: ${JSON.stringify(ecarts)} });
else { ${author} ${save('test/calcul.test.mjs', GOOD_TEST)} }`;
const FIX = "'fix(calcul): respecte le plafond\\nProblème : plafond ignoré.'";
const ECART = [{ resume: 'les décimales sont arrondies', test: CAUGHT }];

test('gardien : un écart constaté est refusé, la correction resserrée est acceptée', (t) => {
  const s = repo(t, engine(ECART, `if (prompt.includes('en dehors du défaut')) { ${save('src/calcul.mjs', FIXED)} } else { ${save('src/calcul.mjs', DRIFT)} } resume(${FIX});`));
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Gardien : les décimales sont arrondies/);
  assert.match(r.out, /Gardien : aucun autre comportement modifié/);
  assert.equal(s.read('src/calcul.mjs'), FIXED);
  assert.ok(!fs.existsSync(path.join(s.dir, 'test', 'aim-gardien.test.mjs')));
  assert.equal(s.git('status', '--porcelain'), '');
});

test('gardien : un écart annoncé est accepté et écrit dans le commit, sans annonce il est refusé', (t) => {
  const said = repo(t, engine(ECART, `${save('src/calcul.mjs', DRIFT)} resume(${FIX} + '\\nChangement voulu : le montant est entier.');`));
  assert.equal(said.run([], { AIM_GARDIEN: 'toujours' }).status, 0);
  assert.match(said.git('log', '-1', '--format=%B'), /Comportement modifié, vérifié par le gardien : les décimales/);

  const silent = repo(t, engine(ECART, `${save('src/calcul.mjs', DRIFT)} resume(${FIX});`));
  const r = silent.run([], { AIM_GARDIEN: 'toujours', AIM_MAX_RETRIES: '1' });
  assert.equal(r.status, 1, r.out);
  assert.equal(silent.git('rev-list', '--count', 'HEAD').trim(), '1');
  assert.equal(silent.git('status', '--porcelain'), '');
});

test('gardien : un écart mineur est noté dans le commit sans refuser la correction', (t) => {
  const s = repo(t, engine([{ ...ECART[0], gravite: 'mineur' }], `${save('src/calcul.mjs', DRIFT)} resume(${FIX});`));
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /Écart mineur relevé par le gardien, sans blocage : les décimales/);
});

test('un commit fait par la personne pendant une passe refusée reste sur la branche', (t) => {
  const s = repo(t, `if (!fs.existsSync('perso.txt')) { fs.writeFileSync('perso.txt', 'à moi'); const g = (...a) => require('node:child_process').execFileSync('git', a); g('add', 'perso.txt'); g('commit', '-q', '-m', 'perso'); }
fs.writeFileSync('src/calcul.mjs', 'export const casse = ;'); resume('fix(calcul): casse');`);
  const r = s.run([], { AIM_MAX_RETRIES: '0' });
  assert.equal(r.status, 1, r.out);
  assert.equal(s.git('log', '-1', '--format=%s').trim(), 'perso');
  assert.equal(s.read('perso.txt'), 'à moi');
  assert.equal(s.git('status', '--porcelain'), '');
});

test('résultat d’une étape : un extrait de test cité dans le journal ne compte pas', () => {
  const log = "[agent 1]   assert.match(r.out, /=== Résultat : étape passée ===/);\n=== Résultat : échec ===\n0 correction(s) intégrée(s) sur 1.\n";
  assert.deepEqual(parseStepOutcome(log, 1, false), { outcome: 'échec', detail: '0 correction(s) intégrée(s) sur 1.' });
});

test('budget d’une Cure : cache non compté, une part par étape, la moitié au plus pour l’audit', () => {
  assert.equal(freshTokens({ totalTokens: 1000, cacheReadTokens: 800 }), 200);
  const step = (args, extra = {}) => ({ kind: 'cure', projectId: 'a', status: 'pending', args, ...extra });
  const queue = [step(['--cure', 'audit']), step(['v1']), step(['v2']), step(['filet']), step(['bilan'], { sansIA: true })];
  assert.equal(cureStepBudget(queue, queue[0], 6000), 3000);
  queue[0].status = 'done';
  assert.equal(cureStepBudget(queue, queue[1], 3000), 1286);
  assert.equal(cureStepBudget(queue, queue[3], 3000), 429, 'les tests renforcés pèsent trois fois moins qu’une vague');
  assert.equal(cureStepBudget(queue, queue[1], Infinity), Infinity);
});

test('reprise après quota : le moteur épuisé ne revient pas comme relecteur', () => {
  const step = { id: 's', kind: 'cure', label: 'x', provider: 'claude', review: 'codex', args: ['run', '--provider', 'claude', '--model', 'sonnet', '--review', 'codex'] };
  assert.equal(redoStep(step, 'codex', '', ['codex']).review, null);
  assert.equal(redoStep(step, 'codex', '', ['codex', 'agy']).review, 'agy');
});

test('gardien : sa réponse est lue même sans bloc, après des commandes pleines d’accolades', (t) => {
  const answer = [`[outil] node -e "if (a) { b() }"`, 'test(() => {', '  ok();', '});', JSON.stringify({ ecarts: ECART }, null, 2)].join('\n');
  const s = repo(t, `if (prompt.includes('GARDIEN DES COMPORTEMENTS')) say(${JSON.stringify(answer)});
else { if (prompt.includes('en dehors du défaut')) { ${save('src/calcul.mjs', FIXED)} } else { ${save('src/calcul.mjs', DRIFT)} } ${save('test/calcul.test.mjs', GOOD_TEST)} resume(${FIX}); }`);
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Gardien : les décimales sont arrondies/);
  assert.doesNotMatch(r.out, /pas de réponse exploitable/);
});

test('gardien : un très long test ne cache pas l’écart à l’auteur', (t) => {
  const long = [{ resume: 'les décimales sont arrondies', test: `${CAUGHT}${'// remplissage\n'.repeat(600)}` }];
  const s = repo(t, engine(long, `if (prompt.includes('en dehors du défaut')) { ${save('src/calcul.mjs', FIXED)} } else { ${save('src/calcul.mjs', DRIFT)} } resume(${FIX});`));
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  const retry = s.prompts().find((p) => p.includes('RÉPARATION RAPIDE'));
  assert.match(retry, /Écart 1 : les décimales sont arrondies/);
  assert.match(retry, /gardien-1\.txt \(à lire en entier\)/);
  assert.equal(s.read('.auto-improve/gardien-1.txt'), long[0].test);
});
