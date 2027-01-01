// Un test qui ne finit jamais, pendant la relecture : le refus du relecteur n’est pas perdu.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BASE_TEST, FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}${save('test/calcul.test.mjs', GOOD_TEST)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;
// Une attente qui n'aboutit jamais, avec une minuterie qui garde le programme ouvert.
const STUCK = `${BASE_TEST}test('bloqué', () => new Promise(() => { setInterval(() => {}, 1000); }));\n`;
const authors = (s) => s.prompts().filter((p) => !p.startsWith('Tu relis'));
const reviews = (s) => s.prompts().filter((p) => p.startsWith('Tu relis'));
const STUCK_ONCE = `if (prompt.startsWith('Tu relis')) say(prompt.includes('NOUVELLE TENTATIVE') ? 'VERDICT: OK' : 'VERDICT: REJET\\nLe plafond nul plante.');
else { ${FIX} if (!prompt.includes('tentative précédente')) ${save('test/calcul.test.mjs', STUCK)} }`;

test('tests bloqués pendant la relecture : son refus arrive quand même à l’auteur', (t) => {
  const s = repo(t, STUCK_ONCE, { config: { baseline: false, checkTimeoutMs: 5000 } });
  const r = s.run(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: '0.2', AIM_MAX_RETRIES: '1', AIM_PREUVE: 'off' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.match(authors(s)[1], /✖ bloqué[\s\S]*timed out[\s\S]*ne finissent pas[\s\S]*Le plafond nul plante/);
  assert.match(authors(s)[0], /--test-timeout=30000 --test-force-exit/);
  assert.match(reviews(s)[1], /Le plafond nul plante/);
});
