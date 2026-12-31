// Renfort de templates/run.mjs : base saine, preuve, tests affaiblis, leçons, repos, Cure et mesure du filet.
// Le vrai run.mjs tourne dans un dépôt jetable ; un faux « claude » joue le scénario donné par FAUX_MOTEUR.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BASE_TEST, FIXED, GOOD_TEST, repo, USELESS_TEST } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;

test('preuve : le test échoue sans la correction et passe avec, le commit le dit', (t) => {
  const s = repo(t, `${FIX}${save('test/calcul.test.mjs', GOOD_TEST)}`);
  const r = s.run();
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /Preuve : le test échoue sans la correction et passe avec elle \(test\/calcul\.test\.mjs\)/);
  assert.equal(s.data('state.json').history[0].preuve, 'prouvee');
  assert.match(r.out, /__AIM_MOTIF__ \{"domaine":"bugs","titre":"respecte le plafond"/);
  assert.equal(s.read('src/calcul.mjs'), FIXED);
  assert.equal(s.git('status', '--porcelain'), '');
});

test('preuve : un test qui passe déjà sans la correction est refusé, puis la vraie preuve acceptée', (t) => {
  const s = repo(t, `${FIX}if (prompt.includes('Correction sans preuve')) {${save('test/calcul.test.mjs', GOOD_TEST)}} else {${save('test/calcul.test.mjs', USELESS_TEST)}}`);
  const r = s.run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /le test joint passe déjà sans la correction/);
  assert.equal(s.data('state.json').history[0].preuve, 'prouvee');
  assert.match(s.data('lecons.json')[0].motif, /sans preuve/);
});

test('preuve : souple accepte faute de mieux et le signale, stricte refuse, « impossible » est noté', (t) => {
  const souple = repo(t, FIX);
  assert.equal(souple.run().status, 0);
  assert.match(souple.git('log', '-1', '--format=%B'), /Preuve : aucun test joint/);

  const stricte = repo(t, FIX);
  const r = stricte.run([], { AIM_PREUVE: 'stricte' });
  assert.equal(r.status, 1, r.out);
  assert.equal(stricte.git('rev-list', '--count', 'HEAD').trim(), '1');
  assert.equal(stricte.git('status', '--porcelain'), '');

  const impossible = repo(t, `${FIX}fs.appendFileSync('.auto-improve/summary.md', '\\nPreuve impossible : matériel requis');`);
  const r2 = impossible.run();
  assert.doesNotMatch(r2.out, /Nouvelle tentative/);
  assert.equal(impossible.data('state.json').history[0].preuve, 'impossible');
});

test('un test supprimé ou désactivé est refusé', (t) => {
  for (const cheat of ["fs.rmSync('test/calcul.test.mjs');fs.writeFileSync('test/autre.test.mjs','');", save('test/calcul.test.mjs', BASE_TEST.replace("test('sous", "test.skip('sous"))]) {
    const s = repo(t, `${FIX}${cheat}`);
    const r = s.run([], { AIM_MAX_RETRIES: '0' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /Tests affaiblis/);
    assert.equal(s.git('status', '--porcelain'), '');
  }
});

test('base saine : un projet déjà en échec est réparé d’abord, sans faire avancer le catalogue', (t) => {
  const broken = BASE_TEST.replace('plafonner(1, 5), 1', 'plafonner(9, 5), 5');
  const s = repo(t, FIX, { tests: broken });
  const r = s.run();
  assert.equal(r.status, 0, r.out);
  assert.match(s.prompts()[0], /échoue sur le code actuel, avant toute modification/);
  const state = s.data('state.json');
  assert.equal(state.history[0].id, 'reparer-verifications');
  assert.equal(state.next, 0);
  assert.equal(s.data('base.json').ok, true);

  const cible = repo(t, FIX, { tests: broken });
  const r2 = cible.run(['--task', 't1']);
  assert.equal(r2.status, 1);
  assert.match(r2.out, /aucun token n'a été dépensé/);
  assert.ok(!fs.existsSync(path.join(cible.dir, '.auto-improve', 'run.lock')));
});

test('repos : trois passages à vide laissent la place, puis le sous-agent revient', (t) => {
  const tasks = [{ id: 'sec', area: 'sécurité', title: 'Sec', focus: 'a' }, { id: 'utile', area: 'bugs', title: 'Utile', focus: 'b' }];
  const s = repo(t, "resume('aucun changement');", { tasks });
  const dry = { id: 'sec', date: '2026-01-01', outcome: 'rien à faire' };
  const ok = { id: 'utile', date: '2026-01-01', outcome: 'commit' };
  s.write('.auto-improve/state.json', JSON.stringify({ next: 0, history: [dry, ok, dry, ok, dry, ok] }));
  assert.match(s.run(['--list']).out, /Prochain : utile/);
  assert.match(s.run(['--list'], { AIM_REPOS: '0' }).out, /Prochain : sec/);
  s.write('.auto-improve/state.json', JSON.stringify({ next: 0, history: [dry, dry, dry, ok, ok, ok, ok] }));
  assert.match(s.run(['--list']).out, /Prochain : sec/);
});

test('mémoire : leçons du projet et motifs des autres projets, vus une seule fois', (t) => {
  const s = repo(t, "resume('aucun changement');");
  s.write('.auto-improve/lecons.json', JSON.stringify([{ tache: 't1', domaine: 'bugs', lecon: 'Vérifie le fuseau horaire.' }]));
  s.write('.auto-improve/motifs.json', JSON.stringify([
    { id: 'm1', projet: 'autre', domaine: 'bugs', titre: 'date inversée', resume: 'Jour et mois.' },
    { id: 'm2', projet: 'moi', domaine: 'bugs', titre: 'le mien', resume: 'x' },
    { id: 'm3', projet: 'autre', domaine: 'sécurité', titre: 'hors sujet', resume: 'x' },
  ]));
  const env = { AIM_MOTIFS: path.join(s.dir, '.auto-improve', 'motifs.json'), AIM_PROJET: 'moi', AIM_CONSIGNE: 'Commence par les tests.' };
  s.run([], env);
  s.run([], env);
  const [first, second] = s.prompts();
  assert.match(first, /Vérifie le fuseau horaire\./);
  assert.match(first, /date inversée : Jour et mois\./);
  assert.match(first, /Méthode : Commence par les tests\./);
  assert.doesNotMatch(first, /le mien|hors sujet/);
  assert.doesNotMatch(second, /date inversée/);
});

const STUCK = `if (process.env.FAUX_NOM === 'agy') {
  fs.writeFileSync('src/calcul.mjs', ${JSON.stringify(FIXED)});
  fs.writeFileSync('test/calcul.test.mjs', ${JSON.stringify(GOOD_TEST)});
  if (!process.env.SANS_RESUME) resume('fix(calcul): respecte le plafond');
  console.error('root agent idle; waiting for 1 background task(s) to finish');
  setInterval(() => {}, 1000);
}`;

test('Gemini bloqué par une commande figée : arrêté, puis son travail est vérifié et commité', (t) => {
  const s = repo(t, STUCK);
  const r = s.run(['--provider', 'agy'], { AIM_ATTENTE_MIN: '0.03' });
  assert.match(r.out, /attend une commande qui ne se termine pas/);
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.equal(s.data('state.json').history[0].preuve, 'prouvee');
  assert.equal(s.read('src/calcul.mjs'), FIXED);
});

test('Gemini arrêté avant son résumé pendant une Cure : la preuve par le test reste exigée', (t) => {
  const s = repo(t, STUCK);
  s.write('.auto-improve/cible.json', JSON.stringify({ id: 'c1', titre: 'Plafond ignoré', domaine: 'bugs', gravite: 'haute', fichier: 'src/calcul.mjs:2', probleme: 'p', scenario: 's', correction: '', etat: 'ouvert', essais: 0 }));
  const r = s.run(['--cible', '.auto-improve/cible.json', '--provider', 'agy'], { AIM_ATTENTE_MIN: '0.03', AIM_GARDIEN: 'off', SANS_RESUME: '1' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.equal(s.data('state.json').history[0].preuve, 'prouvee');
  assert.match(s.git('log', '-1', '--format=%s'), /^fix: Plafond ignoré/);
});
