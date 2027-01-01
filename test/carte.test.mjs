// Carte des zones sans tests et examen caché : AIM trouve seul ce qui n'est pas protégé, puis note les tests écrits.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const PRIX = `// Prix après remise.
export function remise(total, taux) {
  if (total <= 0 || taux < 0) return 0;
  if (total > 100 && taux > 0) return total - taux - 1;
  return total - taux;
}
`;
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { remise } from '../src/prix.mjs';\n";
const SERIOUS = `${HEAD}test('remise', () => {
  for (const [a, b, r] of [[0, 1, 0], [1, -1, 0], [1, 0, 1], [-1, 0, 0], [101, 0, 101], [101, 1, 99], [100, 1, 99], [102, 2, 99], [50, 2, 48]]) assert.equal(remise(a, b), r);
});
`;
const HOLLOW = `${HEAD}test('remise tourne', () => { remise(101, 1); remise(0, 0); remise(5, 1); });\n`;

function project(t, engine, options = {}) {
  const s = repo(t, engine, { source: FIXED, tests: `${GOOD_TEST}test('égal', () => { assert.equal(plafonner(5, 5), 5); assert.equal(plafonner(6, 5), 5); });\n`, config: { checks: [{ label: 'Tests', command: 'node --test' }] }, ...options });
  s.write('src/prix.mjs', PRIX);
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'prix');
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', filet: { survivants: [], essais: [] }, constats: [] }));
  return s;
}
const step = (s, env = {}) => s.run(['--cure', 'filet'], { AIM_MAX_RETRIES: '0', ...env });

test('carte : le fichier qu’aucun test n’exécute est choisi seul, testé, puis noté par un examen caché', (t) => {
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}resume('test(prix): remise');`);
  const r = step(s);
  assert.equal(r.status, 0, r.out);
  const prompt = s.prompts().at(-1);
  assert.match(prompt, /Fichier : src\/prix\.mjs\nLignes : 2-5\nFonctions : remise/);
  assert.match(prompt, /aucun test n'exécute ce code/);
  assert.doesNotMatch(prompt, /remplacer «/, 'les bugs de l’examen ne sont pas montrés');
  assert.match(s.git('log', '-1', '--format=%B'), /Examen caché : \d+ bug\(s\) caché\(s\) attrapé\(s\) sur \d+, contre 0 sur \d+ avant/);
  const { filet } = s.data('cure.json');
  const zone = filet.carte.zones.find((z) => z.file === 'src/prix.mjs');
  assert.equal(zone.etat, 'protégée');
  assert.ok(zone.apres.attrapes > zone.avant.attrapes);
  assert.deepEqual(filet.couvertureAvant, { lignes: 7, executees: 3 });

  const calls = s.prompts().length;
  assert.match(step(s).out, /rien à faire/);
  assert.equal(s.prompts().length, calls, 'une zone protégée ne coûte aucun appel');
  const report = s.run(['--cure', 'bilan']);
  assert.match(report.out, /Code JavaScript exécuté par les tests : 43 % avant, 100 % après \(0 lignes sur 7/);
  assert.match(report.out, /Zones testées[\s\S]*src\/prix\.mjs \(remise\)/);
  assert.equal(s.git('worktree', 'list').trim().split('\n').length, 1);
});

test('carte : des tests qui exécutent le code sans rien vérifier sont refusés, avec un indice mais pas la réponse', (t) => {
  const s = project(t, `if (prompt.includes('examen caché')) fs.writeFileSync('.auto-improve/reprise', prompt); ${save('test/prix.test.mjs', HOLLOW)}resume('test(prix): creux');`);
  const r = step(s, { AIM_MAX_RETRIES: '1' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /n'attrapent aucun bug de plus à l'examen caché/);
  const retry = s.read('.auto-improve/reprise');
  assert.match(retry, /Des bugs passent encore dans : remise/);
  assert.doesNotMatch(retry, /remplacer «/);
  assert.equal(s.git('status', '--porcelain').trim(), '');
  step(s);
  const zone = s.data('cure.json').filet.carte.zones.find((z) => z.file === 'src/prix.mjs');
  assert.equal(zone.essais, 2);
  assert.match(step(s).out, /rien à faire/, 'une zone qui résiste deux fois laisse la place');
});

test('carte : un test instable n’annule ni la carte ni l’examen, et ne compte pas comme un bug attrapé', (t) => {
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}resume('test(prix): remise');`);
  // Échoue quand il tourne avec toute la suite dans une copie, et réussit relancé seul. Il cite prix.mjs : l'examen le lance aussi.
  s.write('test/instable.test.mjs', `// prix.mjs
import test from 'node:test';
import fs from 'node:fs';
test('fragile', () => {
  if (fs.existsSync('.auto-improve/moteur.cjs')) return;
  const seul = fs.existsSync('deja-vu');
  if (seul) { fs.rmSync('deja-vu'); return; }
  fs.writeFileSync('deja-vu', '');
  throw new Error('machine chargée');
});
`);
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'instable');
  const r = step(s);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Test instable : test\/instable\.test\.mjs échoue avec toute la suite et réussit seul\. La mesure continue/);
  const zone = s.data('cure.json').filet.carte.zones.find((z) => z.file === 'src/prix.mjs');
  assert.equal(zone.avant.attrapes, 0, 'son échec ne fait pas croire qu’un bug est vu');
  assert.equal(zone.etat, 'protégée');
  assert.match(step(s, { AIM_TESTS_INSTABLES: '0' }).out, /rien à faire/);
});

test('carte : une zone impossible à tester est notée au bilan et n’est plus demandée', (t) => {
  const s = project(t, "resume('chore: rien\\nZone non testable : le module parle au matériel dès son chargement.');");
  step(s);
  const zone = s.data('cure.json').filet.carte.zones.find((z) => z.file === 'src/prix.mjs');
  assert.deepEqual([zone.etat, zone.note], ['impossible', 'le module parle au matériel dès son chargement.']);
  assert.match(step(s).out, /rien à faire/);
  assert.match(s.run(['--cure', 'bilan']).out, /Zones impossibles à tester sans changer le code\n- src\/prix\.mjs : le module parle au matériel/);
});

test('carte : les lignes témoins de la note finale ne servent jamais à l’examen, et le réglage coupe tout', (t) => {
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}resume('test(prix): remise');`);
  const text = 'if (total <= 0 || taux < 0) return 0;';
  const essais = [{ file: 'src/prix.mjs', index: PRIX.indexOf(' <= '), from: ' <= ', to: ' < ', line: 3, text, temoin: true, attrape: false }];
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', filet: { survivants: [], essais }, constats: [] }));
  const r = step(s);
  assert.equal(r.status, 0, r.out);
  const { vus } = s.data('cure.json').filet.carte.zones.find((z) => z.file === 'src/prix.mjs');
  const line3 = [PRIX.indexOf(text), PRIX.indexOf(text) + text.length];
  assert.ok(vus.length >= 3 && vus.every((k) => { const at = Number(k.split('\0')[1]); return at < line3[0] || at > line3[1]; }));

  const off = project(t, 'process.exit(1);');
  assert.match(step(off, { AIM_CARTE: '0' }).out, /rien à faire/);
});

test('carte : un vrai bug découvert en écrivant les tests devient une issue', (t) => {
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}fs.appendFileSync('.auto-improve/constats-a-publier.md', '## Remise négative acceptée\\n\\nsrc/prix.mjs:5\\n');resume('test(prix): remise');`);
  s.write('.auto-improve/gh.json', JSON.stringify({ visibility: 'PRIVATE', issues: [] }));
  const r = step(s, { FAUX_GH: `${s.dir}/.auto-improve/gh.json` });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.data('gh.json').issues.map((i) => i.title), ['Remise négative acceptée']);
  const prompt = s.prompts().at(-1);
  assert.match(prompt, /Chaque bloc deviendra une issue GitHub/);
  assert.doesNotMatch(prompt, /Corrige UN problème réel/);
  assert.equal(r.out.match(/Tester src\/prix\.mjs/g).length, 1, 'annoncé une seule fois');
});

test('carte : une passe ordinaire de tests reçoit les zones les plus exposées', (t) => {
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}resume('test(prix): remise');`, { tasks: [{ id: 'tests', area: 'tests', title: 'Un test', scope: 'fix', focus: 'Choisis une fonction.' }] });
  const r = s.run([], { AIM_MAX_RETRIES: '0' });
  assert.equal(r.status, 0, r.out);
  assert.match(s.prompts().at(-1), /Choisis une fonction\.[\s\S]*Zones les plus exposées[\s\S]*- src\/prix\.mjs, lignes 2-5 \(remise\) : aucun test/);
});

test('carte : sans relevé possible, l’examen décide seul et une zone déjà protégée est passée', (t) => {
  // Un script qui cite vitest : les positions relevées par Node ne seraient pas fiables.
  const s = project(t, `${save('test/prix.test.mjs', SERIOUS)}resume('test(prix): remise');`);
  s.write('package.json', JSON.stringify({ type: 'module', scripts: { test: 'node --test', ui: 'vitest' } }));
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'vitest');
  const r = step(s);
  assert.equal(r.status, 0, r.out);
  assert.match(s.prompts().at(-1), /Fichier : src\/prix\.mjs\n/);
  const { filet } = s.data('cure.json');
  assert.equal(filet.couvertureAvant, null);
  assert.equal(filet.carte.zones.find((z) => z.file === 'src/prix.mjs').motif, 'non relevé');
});
