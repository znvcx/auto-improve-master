// Cure, mesure du filet et ateliers de templates/run.mjs, dans un dépôt jetable (voir renfort-outils.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BASE_TEST, FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;

const FINDING = { titre: 'Plafond ignoré', gravite: 'haute', fichier: 'src/calcul.mjs:2', probleme: 'Le plafond n’est pas appliqué.', scenario: 'plafonner(9, 5) donne 9', correction: 'Renvoyer max.' };
const CURE_ENGINE = `
if (prompt.includes("Tu es l'AUDITEUR « bugs »")) json({ constats: [${JSON.stringify(FINDING)}, { ...${JSON.stringify(FINDING)}, titre: 'Fausse alerte', gravite: 'critique' }] });
else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });
else if (prompt.includes('CONTRE-ENQUÊTEUR')) json({ avis: [{ id: 'c1', confirme: true, gravite: 'haute' }, { id: 'c2', confirme: false, raison: 'garde en amont' }] });
else if (prompt.includes('passe inaperçue')) { ${save('test/filet.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('égalité et dépassement', () => { assert.equal(plafonner(5, 5), 5); assert.equal(plafonner(4, 5), 4); });\n")}resume('test(calcul): couvre le plafond'); }
else { ${FIX}${save('test/calcul.test.mjs', GOOD_TEST)} }`;

test('filet : les tests ajoutés doivent attraper au moins un bug injecté, et rien d’autre ne bouge', (t) => {
  const s = repo(t, CURE_ENGINE, { source: FIXED });
  const survivor = { file: 'src/calcul.mjs', index: FIXED.indexOf(' > '), from: ' > ', to: ' < ', line: 2, text: 'if (n > max) return max;' };
  s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [survivor] }, constats: [] }));
  const r = s.run(['--cure', 'filet']);
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /Bugs injectés attrapés en plus : 1 sur 1/);

  const useless = repo(t, `${save('test/filet.test.mjs', BASE_TEST.replace('1, 5), 1', '5, 5), 5'))}resume('test(calcul): inutile');`, { source: FIXED });
  useless.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [{ ...survivor, to: ' >= ' }] }, constats: [] }));
  const r2 = useless.run(['--cure', 'filet'], { AIM_MAX_RETRIES: '0' });
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /n'attrapent aucun des bugs injectés/);
});

test('filet : la remarque mineure du relecteur est corrigée aussitôt, sinon elle devient une issue', (t) => {
  const covered = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('égalité et dépassement', () => { assert.equal(plafonner(5, 5), 5); assert.equal(plafonner(4, 5), 4); });\n";
  const survivor = { file: 'src/calcul.mjs', index: FIXED.indexOf(' > '), from: ' > ', to: ' < ', line: 2, text: 'if (n > max) return max;' };
  for (const [touch, commits, issues] of [
    [`${save('test/filet.test.mjs', `${covered}// dossier nettoyé\n`)}resume('test(calcul): nettoie le dossier');`, 3, []],
    ['', 2, ['le dossier temporaire reste sur disque.']],
  ]) {
    const s = repo(t, `if (prompt.startsWith('Tu relis')) say(prompt.includes('Objectif annoncé : Retouche') ? 'VERDICT: OK' : 'VERDICT: RESERVE\\nPROBLÈME : le dossier temporaire reste sur disque.');
else if (prompt.includes('Retouche :')) { ${touch} } else { ${save('test/filet.test.mjs', covered)}resume('test(calcul): couvre le plafond'); }`, { source: FIXED });
    s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [survivor] }, constats: [] }));
    s.write('.auto-improve/gh.json', JSON.stringify({ visibility: 'PRIVATE', issues: [] }));
    const r = s.run(['--cure', 'filet', '--review', 'claude'], { AIM_MAX_RETRIES: '0', FAUX_GH: path.join(s.dir, '.auto-improve', 'gh.json') });
    assert.equal(r.status, 0, r.out);
    assert.equal(s.git('log', '--format=%s').trim().split('\n').length, commits, r.out);
    assert.deepEqual(s.data('gh.json').issues.map((i) => i.title), issues);
    assert.deepEqual(s.data('cure.json').filet.survivants, []);
    assert.equal(s.data('state.json').history.length, 1);
  }
});

test('Cure : un défaut réel laissé sans correction reste au bilan, un doublon disparaît', (t) => {
  const s = repo(t, `if (prompt.includes("Tu es l'AUDITEUR « bugs »")) json({ constats: [${JSON.stringify(FINDING)}, { ...${JSON.stringify(FINDING)}, titre: 'Le même autrement' }] });
else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });
else if (prompt.includes('CONTRE-ENQUÊTEUR')) json({ avis: [{ id: 'c1', confirme: true, gravite: 'haute' }, { id: 'c2', confirme: false, raison: 'Doublon de c1.' }] });
else resume('fix(calcul): rien\\nCorrection impossible : fichier protégé.');`);
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '1' }).status, 0);
  assert.deepEqual(s.data('cure.json').constats.map((c) => c.id), ['c1']);
  s.run(['--cure', 'suivant']);
  const [c1] = s.data('cure.json').constats;
  assert.deepEqual([c1.etat, c1.note], ['non résolu', 'fichier protégé.']);
});

test('filet : un bug listé est retrouvé même si le code a bougé depuis l’audit', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `// une ligne de plus\n\n${FIXED}` });
  s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [{ file: 'src/calcul.mjs', index: FIXED.indexOf(' > '), from: ' > ', to: ' < ', line: 2, text: 'if (n > max) return max;' }] }, constats: [] }));
  const r = s.run(['--cure', 'filet']);
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /attrapés en plus : 1 sur 1/);
  assert.deepEqual(s.data('cure.json').filet.survivants, []);
});

test('atelier : retiré sans toucher aux dépendances du projet', (t) => {
  const s = repo(t, '');
  s.write('node_modules/lib/index.js', 'précieux');
  const dir = s.run(['--atelier', 'ouvrir']).out.match(/^ATELIER (.+)$/m)[1].trim();
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/lib/index.js'), 'utf8'), 'précieux');
  s.run(['--atelier', dir]);
  assert.ok(!fs.existsSync(dir));
  assert.equal(s.read('node_modules/lib/index.js'), 'précieux');
  assert.equal(s.run(['--atelier', s.dir]).status, 1, 'un dossier inconnu n’est jamais effacé');
  assert.ok(fs.existsSync(path.join(s.dir, 'src')));
});

// Six fonctions sans test : des bugs partout, sur des lignes différentes.
const LIGNES = Array.from({ length: 6 }, (_, i) => `export const f${i} = (a, b) => a > b && b > ${i};`).join('\n');

test('Cure : la note vient de bugs jamais montrés à l’IA', (t) => {
  // L'auteur ne couvre que les lignes citées dans sa consigne.
  const s = repo(t, `
if (prompt.includes('passe inaperçue')) {
  const vues = [...new Set([...prompt.matchAll(/src\\/calcul\\.mjs:(\\d+)/g)].map((m) => Number(m[1]) - 1))];
  const cas = vues.map((i) => 'assert.equal(m.f' + i + '(' + (i + 2) + ',' + (i + 1) + '), true); assert.equal(m.f' + i + '(' + (i + 1) + ',' + (i + 1) + '), false); assert.equal(m.f' + i + '(' + (i + 1) + ',' + i + '), false); assert.equal(m.f' + i + '(0,' + (i + 1) + '), false);').join('\\n');
  fs.writeFileSync('test/filet.test.mjs', "import test from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport * as m from '../src/calcul.mjs';\\ntest('lignes vues', () => {\\n" + cas + '\\n});\\n');
  resume('test(calcul): couvre les lignes citées');
} else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });`, {
    source: `${LIGNES}\n`, tests: "import test from 'node:test';\nimport '../src/calcul.mjs';\ntest('chargement', () => {});\n",
    config: { checks: [{ label: 'Tests', command: 'node --test' }] },
  });
  assert.equal(s.run(['--cure', 'audit']).status, 0);
  const { filet } = s.data('cure.json');
  const temoins = new Set(filet.essais.filter((m) => m.temoin).map((m) => m.line));
  const montres = new Set(filet.essais.filter((m) => !m.temoin).map((m) => m.line));
  assert.deepEqual([temoins.size, montres.size], [3, 3]);
  assert.ok(filet.survivants.length && filet.survivants.every((m) => montres.has(m.line) && !temoins.has(m.line)));
  assert.deepEqual(filet.avant, { essayes: 9, attrapes: 0, aveugle: true });

  const renfort = s.run(['--cure', 'filet'], { AIM_CARTE: '0' });
  assert.equal(renfort.status, 0, renfort.out);
  const consigne = s.prompts().find((p) => p.includes('passe inaperçue'));
  for (const line of temoins) assert.ok(!consigne.includes(`src/calcul.mjs:${line} `), `ligne ${line} montrée`);

  // Les tests n'attrapent que les bugs montrés : la note ne doit pas monter.
  const report = s.run(['--cure', 'bilan']);
  assert.match(report.out, /attrapés par les tests : 0 % avant, 0 % après \(9 bug\(s\) jamais montrés à l'IA ; code JavaScript seulement\)/);
  assert.deepEqual(s.data('cure.json').filet.apres, { essayes: 9, attrapes: 0, aveugle: true });
  const { essais, survivants } = s.data('cure.json').filet;
  const vus = essais.filter((m) => !m.temoin).length;
  assert.ok(survivants.length < vus);
  assert.ok(report.out.includes(`pour écrire les tests : 0 sur ${vus} attrapés avant, ${vus - survivants.length} après`), report.out);
});

test('Cure : un petit fichier ne pèse pas autant qu’un gros, et un bilan sans mesure de départ note aussi à l’aveugle', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `${FIXED}${LIGNES}\n` });
  s.write('src/petit.mjs', 'export const g = (a, b) => a > b && b > 1;\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'petit');
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_MAX: '14' }).status, 0);
  const cure = s.data('cure.json');
  const count = (f) => cure.filet.essais.filter((m) => m.file === f).length;
  assert.deepEqual([count('src/calcul.mjs'), count('src/petit.mjs')], [12, 2]);

  s.write('.auto-improve/cure.json', JSON.stringify({ ...cure, filet: {} }));
  assert.match(s.run(['--cure', 'bilan']).out, /non mesuré avant, \d+ % après \(\d+ bug\(s\) jamais montrés/);
});

test('Cure : le nombre de bugs injectés se règle', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `${FIXED}${LIGNES}\n` });
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_MAX: '4' }).status, 0);
  assert.equal(s.data('cure.json').filet.essais.length, 4);
});

// Un projet dont la suite ne connaît que .NET, avec des tests Node à côté.
const SANS_NODE = { checks: [{ label: 'tests .NET', command: 'echo dotnet test' }] };

test('Cure : des tests que rien ne lance sont signalés et aucun score n’est inventé', (t) => {
  const s = repo(t, CURE_ENGINE, { config: SANS_NODE });
  const audit = s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '20' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /Tests qu'aucune vérification ne lance : test\/calcul\.test\.mjs/);
  assert.equal(s.data('cure.json').filet.avant, null);
  assert.deepEqual(s.data('cure.json').testsNonLances, ['test/calcul.test.mjs']);

  // Le test écrit pour Node sert quand même de preuve, et l'IA sait qu'elle ne doit pas le lancer d'ailleurs.
  const fix = s.run(['--cure', 'suivant']);
  assert.equal(fix.status, 0, fix.out);
  assert.equal(s.data('cure.json').constats[0].preuve, 'prouvee', fix.out);
  assert.ok(s.prompts().some((p) => /Ne les lance jamais depuis une autre suite/.test(p)));

  // Une Cure d'avant cette règle avait enregistré 0 % : le bilan ne le reprend pas.
  const cure = s.data('cure.json');
  const essai = { file: 'src/calcul.mjs', index: 1, from: ' > ', to: ' < ', line: 2, text: 'x', attrape: false };
  s.write('.auto-improve/cure.json', JSON.stringify({ ...cure, filet: { avant: { essayes: 1, attrapes: 0 }, survivants: [essai], essais: [essai] } }));
  assert.match(s.run(['--cure', 'filet']).out, /rien à faire/);
  const report = s.run(['--cure', 'bilan']);
  assert.match(report.out, /attrapés par les tests : non mesuré/);
  assert.match(report.out, /filet : non mesuré/);
  assert.equal(s.data('cure.json').filet.avant, null);
});

test('Cure : « npm test » et une commande inconnue sont réputés lancer les tests', (t) => {
  for (const command of ['npm test', 'make verif']) {
    const s = repo(t, CURE_ENGINE, { config: { checks: [{ label: 'Tests', command }] } });
    assert.doesNotMatch(s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '1' }).out, /aucune vérification ne lance/);
  }
});
