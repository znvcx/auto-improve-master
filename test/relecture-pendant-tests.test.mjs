// La relecture avance pendant les tests longs, et les deux avis partent ensemble vers l’auteur.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}${save('test/calcul.test.mjs', GOOD_TEST)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;
// Échoue autant de fois que le dit le fichier compteur, puis réussit.
const CAPRICE = `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('capricieux', () => {
  const file = '.auto-improve/pannes';
  const left = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
  if (left) fs.writeFileSync(file, String(left - 1));
  assert.equal(left, 0);
});
`;
const SUITE = { checks: [{ label: 'Tests', command: 'node --test' }], baseline: false };
const authored = (s) => s.prompts().filter((p) => !p.startsWith('Tu relis')).length;
const reviews = (s) => s.prompts().filter((p) => p.startsWith('Tu relis'));

function project(t, engine, config = SUITE) {
  const s = repo(t, engine, { config });
  s.write('test/caprice.test.mjs', CAPRICE);
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'test capricieux');
  s.write('.auto-improve/gh.json', JSON.stringify({ visibility: 'PRIVATE', issues: [] }));
  return { ...s, go: (args = [], env = {}) => s.run(args, { FAUX_GH: path.join(s.dir, '.auto-improve', 'gh.json'), ...env }), issues: () => s.data('gh.json').issues };
}

const SLOW = { checks: [{ label: 'Tests', command: 'node .auto-improve/lent.cjs' }], baseline: false };
const slow = (s, code) => s.write('.auto-improve/lent.cjs', `const fs = require('node:fs');
const go = () => { fs.appendFileSync('.auto-improve/ordre', 'tests '); ${code} };
setTimeout(go, 1200);`);
const REVIEW = "fs.appendFileSync('.auto-improve/ordre', 'relecture ');";

test('tests longs : la relecture n’attend pas leur fin, et un échec des deux part en un seul essai', (t) => {
  const s = project(t, `if (prompt.startsWith('Tu relis')) { ${REVIEW} say(fs.existsSync('.auto-improve/repris') ? 'VERDICT: OK' : 'VERDICT: REJET\\nLe plafond nul plante.'); }
else { if (prompt.includes('tentative précédente')) fs.writeFileSync('.auto-improve/repris', ''); ${FIX} }`, SLOW);
  slow(s, "if (!fs.existsSync('.auto-improve/repris')) { console.log('PANNE-TEST'); process.exitCode = 1; }");
  const r = s.go(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: '0.2', AIM_MAX_RETRIES: '1', AIM_PREUVE: 'off' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.match(s.read('.auto-improve/ordre'), /^relecture tests /);
  assert.equal(authored(s), 2);
  const again = s.prompts().filter((p) => !p.startsWith('Tu relis')).at(-1);
  assert.match(again, /PANNE-TEST[\s\S]*Le plafond nul plante/);
  assert.match(reviews(s)[0], /tournent en ce moment/);
});

test('tests en échec et remarque mineure du relecteur : elle arrive aussi à l’auteur, puis au relecteur', (t) => {
  const s = project(t, `if (prompt.startsWith('Tu relis')) say(fs.existsSync('.auto-improve/repris') ? 'VERDICT: OK' : 'VERDICT: RESERVE\\nPROBLÈME : le plafond nul est mal affiché.');
else { if (prompt.includes('tentative précédente')) fs.writeFileSync('.auto-improve/repris', ''); ${FIX} }`, SLOW);
  slow(s, "if (!fs.existsSync('.auto-improve/repris')) { console.log('PANNE-TEST'); process.exitCode = 1; }");
  const r = s.go(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: '0.2', AIM_MAX_RETRIES: '1', AIM_PREUVE: 'off' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  const again = s.prompts().filter((p) => !p.startsWith('Tu relis')).at(-1);
  assert.match(again, /PANNE-TEST[\s\S]*Remarque mineure[\s\S]*plafond nul est mal affiché/);
  assert.doesNotMatch(again, /refusé par la contre-expertise/);
  assert.match(reviews(s)[1], /plafond nul est mal affiché/);
});

test('tests rapides, ou réglage à 0 : la relecture vient après, et pas du tout si les tests échouent', (t) => {
  for (const delay of ['60', '0']) {
    const s = project(t, `if (prompt.startsWith('Tu relis')) { ${REVIEW} say('VERDICT: OK'); } else { ${FIX} }`, SLOW);
    slow(s, 'process.exitCode = 1;');
    s.go(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: delay, AIM_MAX_RETRIES: '0', AIM_PREUVE: 'off' });
    assert.equal(s.read('.auto-improve/ordre'), 'tests ');
    assert.equal(reviews(s).length, 0);
  }
});

test('tests qui laissent un fichier pendant la relecture : le relecteur n’est pas accusé', (t) => {
  const s = project(t, `if (prompt.startsWith('Tu relis')) say('VERDICT: OK'); else { ${FIX} }`, SLOW);
  slow(s, "fs.writeFileSync('trace.txt', 'x');");
  const r = s.go(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: '0.2', AIM_PREUVE: 'off' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.equal(reviews(s).length, 2);
});
