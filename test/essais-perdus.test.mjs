// Ce qui faisait perdre des essais : test instable, relecture tardive, refus sans droit de réponse, verrou volé.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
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

test('test instable : la correction est commitée au premier essai et le test reçoit son issue', (t) => {
  const s = project(t, `${FIX}${save('.auto-improve/pannes', '1')}`);
  const r = s.go();
  assert.match(r.out, /Test instable, sans rapport avec la correction : test\/caprice\.test\.mjs/);
  assert.match(r.out, /=== Résultat : commit ===/);
  assert.equal(authored(s), 1);
  assert.deepEqual(s.issues().map((i) => i.title), ['Test instable : test/caprice.test.mjs']);
  assert.deepEqual(s.data('state.json').history.at(-1).incidents, ['test-instable']);
});

test('anciens compteurs : les passes de Cure sortent de l’entretien sans changer le total', (t) => {
  const s = project(t, FIX);
  s.write('.auto-improve/state.json', JSON.stringify({ next: 0, history: ['a', 'cure-audit', 'cure-c1'].map((id) => ({ id, date: '2026-12-01T10:00:00.000Z', outcome: 'commit' })), stats: { totalPasses: 3, commits: 3, catalogPasses: 3, issuePasses: 0 } }));
  s.go();
  const { totalPasses, catalogPasses, curePasses } = s.data('state.json').stats;
  assert.deepEqual([totalPasses, catalogPasses, curePasses], [4, 2, 2]);
});

test('vrai échec ailleurs dans la suite : toujours refusé', (t) => {
  const s = project(t, `${FIX}${save('.auto-improve/pannes', '99')}`);
  const r = s.go([], { AIM_MAX_RETRIES: '0' });
  assert.match(r.out, /=== Résultat : échec ===/);
  assert.match(r.out, /Tests en échec/);
  assert.equal(s.git('log', '--format=%s').trim().split('\n').length, 2);
});

test('test instable écrit par l’auteur : il lui revient avec l’explication, et le réglage coupe ces essais', (t) => {
  const s = project(t, `if (!prompt.includes('ce test est instable')) { ${FIX}${save('test/caprice.test.mjs', `${CAPRICE}// repris\n`)}${save('.auto-improve/pannes', '1')} }`);
  const r = s.go([], { AIM_MAX_RETRIES: '1', AIM_PREUVE: 'off' });
  assert.equal(authored(s), 2, r.out);
  assert.match(s.prompts().at(-1), /ce test est instable/);

  const off = project(t, `${FIX}${save('.auto-improve/pannes', '1')}`);
  assert.doesNotMatch(off.go([], { AIM_MAX_RETRIES: '0', AIM_TESTS_INSTABLES: '0' }).out, /nouvel essai de/);
});

test('premier refus du relecteur au dernier essai : l’auteur peut y répondre une fois, pas deux', (t) => {
  const engine = (verdict) => `if (prompt.startsWith('Tu relis')) say(${verdict}); else { const n = fs.existsSync('.auto-improve/n') ? 1 : 0; fs.writeFileSync('.auto-improve/n', '1');
${FIX} if (!n) fs.writeFileSync('src/calcul.mjs', 'export const casse = ;'); }`;
  const ok = project(t, engine("prompt.includes('NOUVELLE TENTATIVE') && prompt.includes('Cas oublié') ? 'VERDICT: OK' : 'VERDICT: REJET\\nCas oublié.'"));
  const r = ok.go(['--review', 'claude'], { AIM_MAX_RETRIES: '1' });
  assert.match(r.out, /en réponse à la relecture[\s\S]*=== Résultat : commit ===/, r.out);
  assert.equal(authored(ok), 3);

  const never = project(t, engine("'VERDICT: REJET\\nCas oublié.'"));
  assert.match(never.go(['--review', 'claude'], { AIM_MAX_RETRIES: '1' }).out, /=== Résultat : échec ===/);
  assert.equal(authored(never), 3);
  const off = project(t, engine("'VERDICT: REJET\\nCas oublié.'"));
  off.go(['--review', 'claude'], { AIM_MAX_RETRIES: '1', AIM_ESSAI_APRES_RELECTURE: '0' });
  assert.equal(authored(off), 2);
});

test('verrou d’un programme disparu : huit programmes le reprennent sans perdre un projet', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-reprise-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const url = pathToFileURL(path.join(import.meta.dirname, '..', 'lib', 'onboard.mjs')).href;
  const file = path.join(dir, 'projects.json');
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((resolve) => { gone.on('close', resolve); });
  // Chaque programme ajoute dix projets et laisse parfois derrière lui le verrou d'un programme mort.
  const body = `import fs from 'node:fs'; import { upsertProjectEntry } from ${JSON.stringify(url)};
const [file, n] = process.argv.slice(1);
for (let i = 0; i < 10; i++) {
  try { fs.writeFileSync(file + '.lock', '${gone.pid}\\n', { flag: 'wx' }); } catch {}
  upsertProjectEntry(file, { id: 'p' + n + '-' + i, path: file + n + i, name: 'P' });
}`;
  const codes = await Promise.all(Array.from({ length: 8 }, (_, n) => new Promise((resolve) => {
    let err = '';
    const child = spawn(process.execPath, ['--input-type=module', '-e', body, file, String(n)], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve(code === 0 ? 0 : err));
  })));
  assert.deepEqual(codes, Array(8).fill(0));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 80);
  assert.deepEqual(fs.readdirSync(dir), ['projects.json']);
});
