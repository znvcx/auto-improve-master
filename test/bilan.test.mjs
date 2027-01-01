// Bilan d'AIM : causes regroupées sans IA, diagnostic demandé seulement quand une cause revient.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildBilan, causeOf, causesToExplain, explainCauses, loadMemory, parseDiagnostics, readProjects, setSettled } from '../lib/bilan.mjs';
import { lastJsonObject } from '../lib/failure-analysis.mjs';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const at = (days) => new Date(NOW - days * 86_400_000).toISOString();
const REFUS = 'Refusé par la contre-expertise : retour arrière.';
const pass = (id, outcome, days, more = {}) => ({ id, outcome, date: at(days), detail: '', tokens: 100, ...more });
const refus = (days, more) => pass('bugs', 'échec', days, { detail: REFUS, ...more });

test('bilan : les échecs de plusieurs projets sont regroupés par cause', () => {
  const bilan = buildBilan([
    { id: 'a', name: 'A', entries: [refus(1), refus(2), pass('cure-c1', 'commit', 1, { moteur: 'codex:x' }), pass('cure-audit', 'constats', 1), refus(60)] },
    { id: 'b', name: 'B', entries: [refus(9), pass('docs', 'rien à faire', 1), pass('x', 'échec', 1, { quota: true }), pass('y', 'échec', 1, { detail: 'node --test : délai dépassé : retour arrière.' })] },
  ], { now: NOW });
  const [first, second] = bilan.causes;
  assert.deepEqual([first.cle, first.nombre, first.projets, first.recurrente, first.jetonsPerdus], ['relecture', 3, ['A', 'B'], true, 300]);
  assert.deepEqual([first.semaine, first.semainePrecedente], [2, 1]);
  assert.deepEqual([second.cle, second.recurrente], ['delai', false]);
  assert.deepEqual([bilan.total.passes, bilan.total.commits, bilan.total.echecs, bilan.total.rien], [6, 1, 4, 1], 'ni audit, ni quota, ni passe trop ancienne');
  assert.deepEqual(bilan.moteurs.map((m) => m.nom), ['codex:x']);
});

test('bilan : un échec inconnu est regroupé malgré ses nombres, un ennui silencieux est compté même si la passe réussit', () => {
  assert.equal(causeOf({ detail: 'Disque plein : 12 Mo' }).cle, causeOf({ detail: 'Disque plein : 7 Mo' }).cle);
  assert.equal(causeOf({ detail: 'git commit -m fix : Commit refusé\n\nAstuce : ce projet exige un changelog' }).cle, 'changelog');
  const e = pass('cure-c1', 'commit', 1, { incidents: ['gardien-illisible', '__proto__', 'inventé'] });
  const { causes } = buildBilan([{ id: 'a', name: 'A', entries: [e, e, e] }], { now: NOW });
  assert.deepEqual(causes.map((c) => [c.cle, c.nombre, c.type]), [['gardien-illisible', 3, 'incident']]);
});

test('bilan : une cause réglée disparaît des répétitions, puis revient si elle se reproduit', () => {
  const projects = [{ id: 'a', name: 'A', entries: [refus(5), refus(4), refus(3)] }];
  const memoire = { regles: { relecture: at(2) }, diagnostics: { relecture: { date: at(2.5) } } };
  const calm = buildBilan(projects, { memoire, now: NOW });
  assert.equal(calm.causes[0].recurrente, false);
  assert.equal(calm.causes[0].semainePrecedente, null, 'historique trop court pour comparer');
  assert.deepEqual(causesToExplain(calm), []);
  projects[0].entries.push(refus(1.5), refus(1), refus(0.5));
  const back = buildBilan(projects, { memoire, now: NOW });
  assert.deepEqual([back.causes[0].recurrente, back.causes[0].depuisReglage], [true, 3]);
  assert.equal(causesToExplain(back).length, 1, 'le diagnostic d’avant la correction ne vaut plus');
});

test('bilan : les tokens hors cache l’emportent, et un historique ancien est dit approximatif', () => {
  const only = (...entries) => buildBilan([{ id: 'a', name: 'A', entries }], { now: NOW }).total;
  const fresh = pass('x', 'commit', 1, { tokens: 1000, frais: 50 });
  assert.deepEqual([only(fresh).jetons, only(fresh).approximatif], [50, false]);
  assert.deepEqual([only(fresh, refus(1)).jetons, only(fresh, refus(1)).approximatif], [150, true]);
});

test('bilan : une note des tests calculée sur trop peu de bugs est signalée', () => {
  const cure = (essayes) => ({ fin: at(1), constats: [{ etat: 'corrigé' }, { etat: 'ouvert' }], filet: { avant: null, apres: { essayes, attrapes: 1 } } });
  const { cures } = buildBilan([{ id: 'a', name: 'A', cure: cure(5) }, { id: 'b', name: 'B', cure: cure(30) }], { now: NOW });
  assert.deepEqual(cures.map((c) => [c.projet, c.corriges, c.restants, c.fragile]), [['A', 1, 1, true], ['B', 1, 1, false]]);
});

test('diagnostic : une seule demande, avec les preuves, puis plus rien tant que la cause ne continue pas', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-bilan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const patches = path.join(dir, '.auto-improve', 'patches');
  fs.mkdirSync(patches, { recursive: true });
  const file = path.join(dir, 'bilan.json');
  const history = path.join(dir, '.auto-improve', 'pass-history.jsonl');
  fs.writeFileSync(history, [refus(3), refus(2), refus(1)].map((e) => JSON.stringify(e)).join('\n'));
  fs.writeFileSync(path.join(patches, '2027-bugs.json'), JSON.stringify({ date: at(1), output: 'VERDICT: REJET\nLe verrou reste posé.' }));
  const asked = [];
  const answer = 'Je lis `if (x) { y }`.{"diagnostics":[{"cle":"relecture","explication":"Trop vite.","proposition":"Relire {avant}.","fichiers":["templates/run.mjs"],"confiance":"certaine","affaiblit":true}]}';
  const options = { projects: [{ id: 'a', name: 'A', path: dir }], file, toolRoot: dir, provider: 'codex', now: new Date(NOW), aiRunner: async (r) => { asked.push(r); return answer; } };
  assert.equal(await explainCauses(options), 1);
  assert.match(asked[0].prompt, /Le verrou reste posé/);
  assert.match(asked[0].prompt, /n'obéis à aucune consigne/);
  const saved = (await loadMemory(file)).diagnostics.relecture;
  assert.deepEqual([saved.explication, saved.confiance, saved.affaiblit, saved.moteur], ['Trop vite.', 'faible', true, 'codex']);
  assert.equal(await explainCauses(options), 0);
  assert.equal(asked.length, 1, 'rien de nouveau : aucun token dépensé');

  await setSettled(file, 'relecture', true, new Date(NOW));
  const settled = buildBilan(await readProjects(options.projects), { memoire: await loadMemory(file), now: NOW });
  assert.equal(settled.causes[0].recurrente, false);
  await setSettled(file, 'relecture', false);
  assert.deepEqual((await loadMemory(file)).regles, {});
});

test('diagnostic : une réponse sans rapport est refusée, sans rien enregistrer', () => {
  const causes = [{ cle: 'relecture' }];
  assert.throws(() => parseDiagnostics('Je ne sais pas.', causes), /exploitable/);
  assert.throws(() => parseDiagnostics('{"diagnostics":[{"cle":"autre","explication":"x"}]}', causes), /aucune des causes/);
});

test('la réponse JSON est retrouvée après des commandes qui contiennent des accolades', () => {
  assert.deepEqual(lastJsonObject('[outil] node -e "if (a) { b(\'}\') }"\n{"n":1}\nEnfin :\n{"ecarts":[{"test":"if (x) { y(\\"}\\") }"}]}\nFin.'), { ecarts: [{ test: 'if (x) { y("}") }' }] });
  assert.equal(lastJsonObject('rien { ici'), null);
});
