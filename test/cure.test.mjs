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

test('Cure : audit contre-vérifié, correction prouvée, puis bilan ; le dépôt reste propre', (t) => {
  const s = repo(t, CURE_ENGINE);
  const audit = s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '20' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /=== Résultat : constats ===\s+1 constat\(s\) à corriger : 1 haute ; 1 écarté/);
  assert.ok(s.data('cure.json').filet.avant.essayes > 0, audit.out);
  assert.equal(s.git('status', '--porcelain'), '');

  const fix = s.run(['--cure', 'suivant']);
  assert.equal(fix.status, 0, fix.out);
  const [c1, c2] = s.data('cure.json').constats;
  assert.deepEqual([c1.etat, c1.preuve, c2.etat], ['corrigé', 'prouvee', 'écarté']);
  assert.match(s.run(['--cure', 'suivant']).out, /plus aucun constat ouvert/);

  const report = s.run(['--cure', 'bilan'], { AIM_MUTATION_SEC: '20' });
  assert.match(report.out, /Défauts corrigés : 1, dont 1 prouvé/);
  assert.match(s.read('.auto-improve/cure-bilan.md'), /Plafond ignoré/);
  assert.equal(s.git('worktree', 'list').trim().split('\n').length, 1, 'aucun atelier oublié');
});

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
