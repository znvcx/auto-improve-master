// Dépôt jetable avec le vrai run.mjs et un faux « claude », pour test/renfort.test.mjs et test/essaim.test.mjs.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
export const BUG = 'export function plafonner(n, max) {\n  if (n > max) return n;\n  return n;\n}\n';
export const FIXED = 'export function plafonner(n, max) {\n  if (n > max) return max;\n  return n;\n}\n';
export const BASE_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('sous le plafond', () => assert.equal(plafonner(1, 5), 1));\n";
export const GOOD_TEST = `${BASE_TEST}test('au-dessus', () => assert.equal(plafonner(9, 5), 5));\n`;
export const USELESS_TEST = `${BASE_TEST}test('encore', () => assert.equal(plafonner(2, 5), 2));\n`;

/** Dépôt avec un vrai bug et un vrai test. `engine` : corps d'un script qui reçoit prompt, fs, say(texte) et json(valeur). */
export function repo(t, engine, { config = {}, tasks, source = BUG, tests = BASE_TEST } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aim-renfort-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
  write('scripts/auto-improve/run.mjs', fs.readFileSync(path.join(ROOT, 'templates', 'run.mjs'), 'utf8'));
  write('scripts/auto-improve/tasks.json', JSON.stringify(tasks ?? [{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x' }]));
  write('scripts/auto-improve/config.json', JSON.stringify({
    name: 'Essai', protected: [], protectedText: 'rien', checks: [{ label: 'Tests', command: 'node --test test/calcul.test.mjs' }], ...config,
  }));
  write('.gitignore', '.auto-improve/\nnode_modules/\n');
  write('.gitattributes', '* -text\n');
  write('package.json', JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  write('src/calcul.mjs', source);
  write('test/calcul.test.mjs', tests);
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const script = `const fs = require('node:fs'); const consigne = process.argv.indexOf('--prompt-file'); const prompt = fs.readFileSync(consigne > 0 ? process.argv[consigne + 1] : 0, 'utf8');
const say = (text) => console.log(JSON.stringify(process.env.FAUX_NOM === 'grok' ? { type: 'text', data: text + '\\n' } : { type: 'assistant', message: { content: [{ type: 'text', text }] } }));
const json = (v) => say(String.fromCharCode(96).repeat(3) + 'json\\n' + JSON.stringify(v) + '\\n' + String.fromCharCode(96).repeat(3));
const resume = (s) => fs.writeFileSync('.auto-improve/summary.md', s);
fs.appendFileSync(process.env.FAUX_JOURNAL, JSON.stringify(prompt) + '\\n');
${engine}`;
  write('.auto-improve/moteur.cjs', script);
  const fake = path.join(dir, '.auto-improve', 'faux.cjs');
  fs.writeFileSync(fake, `const cp = require('node:child_process'); const { spawn, spawnSync } = cp;
const moteur = (c) => /^(claude|codex|agy|grok)(\\.exe)?$/.exec(require('node:path').basename(c))?.[1];
// Faux GitHub : ses issues vivent dans le fichier FAUX_GH ; sans lui, « gh » est en panne.
const gh = (a) => {
  const file = process.env.FAUX_GH;
  if (!file) return { status: 1, stdout: '', stderr: 'gh en panne' };
  const fs = require('node:fs');
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  const arg = (n) => a[a.indexOf(n) + 1];
  const done = (v = '') => { fs.writeFileSync(file, JSON.stringify(db)); return { status: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' }; };
  if (a[0] === 'repo') return done({ visibility: db.visibility });
  if (a[0] !== 'issue') return done();
  if (a[1] === 'list') return done(db.issues.filter((i) => arg('--state') !== 'open' || i.state === 'OPEN'));
  if (a[1] === 'create') { db.issues.push({ number: db.issues.length + 1, title: arg('--title'), body: fs.readFileSync(arg('--body-file'), 'utf8'), state: 'OPEN', labels: [], comments: [] }); return done('https://example.invalid/issues/' + db.issues.length + '\\n'); }
  const issue = db.issues.find((i) => i.number === Number(a[2]));
  if (a[1] === 'close') Object.assign(issue, { state: 'CLOSED', stateReason: 'NOT_PLANNED' });
  return done(issue);
};
cp.spawnSync = (c, a, o) => (moteur(c) ? { status: 0 } : c === 'gh' ? gh(a) : spawnSync(c, a, o));
cp.spawn = (c, a, o) => (moteur(c) ? spawn(process.execPath, [${JSON.stringify(path.join(dir, '.auto-improve', 'moteur.cjs'))}, ...a], { ...o, env: { ...(o.env ?? process.env), FAUX_NOM: moteur(c) } }) : spawn(c, a, o));
require('node:module').syncBuiltinESMExports();`);
  const journal = path.join(dir, '.auto-improve', 'consignes.jsonl');
  const env = (extra = {}) => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AIM_') && !k.startsWith('NODE_TEST'))),
    NODE_OPTIONS: `--require "${fake.replaceAll('\\', '/')}"`, FAUX_JOURNAL: journal, AIM_PROFILE: '0', ...extra,
  });
  const run = (args = [], extra = {}, file = 'scripts/auto-improve/run.mjs') => {
    const r = spawnSync(process.execPath, [file, ...args], { cwd: dir, encoding: 'utf8', timeout: 90_000, env: env(extra) });
    return { ...r, out: r.stdout + r.stderr };
  };
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  return { dir, git, run, read, write, prompts: () => read('.auto-improve/consignes.jsonl').trim().split('\n').map((l) => JSON.parse(l)), data: (f) => JSON.parse(read(`.auto-improve/${f}`)) };
}
