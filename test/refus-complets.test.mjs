// Aucun refus du relecteur ne se perd, d'un essai à l'autre ni d'une passe à l'autre.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { upsertProjectEntry } from '../lib/onboard.mjs';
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
  assert.match(authors(s)[1], /ne finissent pas[\s\S]*Le plafond nul plante/);
  assert.match(reviews(s)[1], /Le plafond nul plante/);
});

test('test de l’auteur qui ne finit pas : repéré seul, sans lancer toute la suite', (t) => {
  const s = repo(t, STUCK_ONCE, { config: { checkTimeoutMs: 5000 } });
  const r = s.run(['--review', 'claude'], { AIM_RELECTURE_PENDANT_TESTS: '0', AIM_MAX_RETRIES: '1', AIM_PREUVE: 'off' });
  assert.match(r.out, /=== Résultat : commit ===/, r.out);
  assert.equal(r.out.match(/Vérification : Tests/g).length, 1);
  assert.equal(reviews(s).length, 1);
});

test('chaque refus reste connu, et la passe suivante repart du travail entier', (t) => {
  const noise = '[outil] lecture '.repeat(200);
  const s = repo(t, `const n = fs.existsSync('.auto-improve/n') ? Number(fs.readFileSync('.auto-improve/n', 'utf8')) : 0;
if (prompt.startsWith('Tu relis')) { fs.writeFileSync('.auto-improve/n', String(n + 1)); say(${JSON.stringify(noise)}); say(['VERDICT: REJET\\nPremier point.', 'VERDICT: REJET\\nSecond point.', 'VERDICT: OK'][n]); }
else if (n < 2) { ${FIX} }
else { fs.writeFileSync('.auto-improve/vu', fs.readFileSync('src/calcul.mjs', 'utf8')); resume('fix(calcul): respecte le plafond'); }`);
  const r = s.run(['--review', 'claude'], { AIM_MAX_RETRIES: '1' });
  assert.match(r.out, /=== Résultat : échec ===/, r.out);
  // Le relecteur lit le motif, pas le récit qui le précède.
  assert.match(reviews(s)[1], /Motif du refus précédent :\nVERDICT: REJET\nPremier point\./);
  assert.match(reviews(s)[0], /TOUS les problèmes/);
  const last = fs.readdirSync(path.join(s.dir, '.auto-improve', 'patches')).filter((f) => f.endsWith('.json')).sort().at(-1);
  assert.equal(s.data(`patches/${last}`).refus.length, 2);

  const again = s.run(['--retry', last.replace('.json', ''), '--review', 'claude'], { AIM_MAX_RETRIES: '0' });
  assert.match(again.out, /=== Résultat : commit ===/, again.out);
  assert.equal(s.read('.auto-improve/vu'), FIXED);
  for (const prompt of [authors(s).at(-1), reviews(s).at(-1)]) {
    assert.match(prompt, /Premier point/);
    assert.match(prompt, /Second point/);
  }
  assert.match(authors(s).at(-1), /DÉJÀ présentes/);
});

test('correctif qui ne s’applique plus : il part en texte et le dépôt reste propre', (t) => {
  const s = repo(t, `if (!prompt.includes('tentative précédente')) { ${save('src/calcul.mjs', FIXED)}resume('fix(calcul): plafond'); }`);
  s.run([], { AIM_MAX_RETRIES: '0', AIM_PREUVE: 'stricte' });
  const [id] = fs.readdirSync(path.join(s.dir, '.auto-improve', 'patches')).filter((f) => f.endsWith('.json'));
  s.write('src/calcul.mjs', 'export const plafonner = (n, max) => Math.min(n, max);\n');
  s.git('commit', '-qam', 'réécriture');
  const r = s.run(['--retry', id.replace('.json', '')], { AIM_MAX_RETRIES: '0' });
  assert.match(r.out, /=== Résultat : rien à faire ===/, r.out);
  assert.match(authors(s).at(-1), /n'est PAS appliqué/);
  assert.equal(s.git('status', '--porcelain').trim(), '');
});

test('test instable rencontré sur une faille : issue lisible, sans chemin de l’ordinateur', (t) => {
  const s = repo(t, `${FIX}${save('.auto-improve/pannes', '1')}`, {
    config: { checks: [{ label: 'Tests', command: 'node --test' }], baseline: false },
    tasks: [{ id: 't1', area: 'sécurité', title: 'Essai', focus: 'x', sensitive: true }],
  });
  s.write('test/caprice.test.mjs', `import test from 'node:test';
import fs from 'node:fs';
test('capricieux', () => {
  const file = '.auto-improve/pannes';
  if (!fs.existsSync(file)) return;
  fs.rmSync(file);
  throw new Error('panne');
});
`);
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'test capricieux');
  s.write('.auto-improve/gh.json', JSON.stringify({ visibility: 'PUBLIC', issues: [] }));
  const r = s.run([], { FAUX_GH: path.join(s.dir, '.auto-improve', 'gh.json') });
  const [issue] = s.data('gh.json').issues;
  assert.equal(issue?.title, 'Test instable : test/caprice.test.mjs', r.out);
  assert.match(issue.body, /panne/);
  assert.ok(!issue.body.replaceAll('\\', '/').toLowerCase().includes(path.basename(s.dir).toLowerCase()), issue.body);
  assert.ok(!issue.body.toLowerCase().includes(os.homedir().toLowerCase()), issue.body);
});

test('verrou en cours d’effacement sous Windows (EPERM) : on attend au lieu d’échouer', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-eperm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'projects.json');
  const open = fs.openSync;
  let refused = 0;
  t.mock.method(fs, 'openSync', (target, ...args) => {
    if (String(target).endsWith('.lock') && refused < 3) {
      refused += 1;
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    }
    return open(target, ...args);
  });
  upsertProjectEntry(file, { id: 'essai', path: dir, name: 'Essai' });
  assert.equal(refused, 3);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1);
  assert.deepEqual(fs.readdirSync(dir), ['projects.json']);
});
