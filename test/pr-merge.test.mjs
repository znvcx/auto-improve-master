import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePr } from '../lib/github.mjs';

const fake = (view, merge = { status: 0, stdout: 'ok', stderr: '' }) => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args.slice(0, 2).join(' '));
    return args[1] === 'view' ? view : merge;
  };
  return { run, calls };
};
const open = { status: 0, stdout: JSON.stringify({ state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE' }), stderr: '' };

test('mergePr fusionne une PR ouverte', async () => {
  const { run, calls } = fake(open);
  const r = await mergePr('.', 5, 'squash', run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['pr view', 'pr merge']);
});

test('mergePr refuse numéro invalide, mode inconnu, brouillon, conflit et PR fermée', async () => {
  const mk = (o) => ({ status: 0, stdout: JSON.stringify({ state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', ...o }), stderr: '' });
  assert.equal((await mergePr('.', '5; rm', 'merge', fake(open).run)).ok, false);
  assert.equal((await mergePr('.', 5, 'force', fake(open).run)).ok, false);
  for (const o of [{ isDraft: true }, { mergeable: 'CONFLICTING' }, { state: 'MERGED' }]) {
    const { run, calls } = fake(mk(o));
    assert.equal((await mergePr('.', 5, 'merge', run)).ok, false);
    assert.deepEqual(calls, ['pr view']);
  }
});

test('mergePr remonte l’erreur de gh', async () => {
  const r = await mergePr('.', 5, 'merge', fake(open, { status: 1, stdout: '', stderr: 'checks requis' }).run);
  assert.deepEqual(r, { ok: false, error: 'checks requis' });
});

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engineEnv, runAsync } from '../lib/exec.mjs';
import { hideModulesLink, prFixPrompt, runPrFix } from '../lib/pr-fix.mjs';

test('engineEnv : ni jeton GitHub ou npm, ni clé d’un autre moteur', () => {
  const base = { PATH: 'x', gh_token: 'a', NPM_TOKEN: 'b', ANTHROPIC_API_KEY: 'c', OPENAI_API_KEY: 'd' };
  assert.deepEqual(engineEnv('claude', base), { PATH: 'x', ANTHROPIC_API_KEY: 'c' });
  assert.deepEqual(engineEnv(null, base), { PATH: 'x' });
});

test('hideModulesLink : le lien node_modules ne part pas dans le commit d’une PR', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-lien-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  // Un fichier joue le lien : comme lui, il échappe au motif « node_modules/ », sur tous les systèmes.
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(dir, 'node_modules'), 'lien');
  const git = (args, cwd) => runAsync('git', args, cwd);
  await hideModulesLink(git, dir);
  assert.equal((await git(['status', '--porcelain'], dir)).stdout.trim(), '?? .gitignore');
});

test('prFixPrompt mentionne conflits et tests', () => {
  const pr = { number: 7, title: 'T', headRefName: 'feat', baseRefName: 'main' };
  const p = prFixPrompt({ name: 'X' }, pr, { conflicts: ['a.js'], checks: '', hasTests: true });
  assert.match(p, /conflits dans : a\.js/);
  assert.match(p, /npm test/);
});

test('runPrFix refuse un fork, agy, un numéro invalide et respecte la simulation', async () => {
  const logs = [];
  const opts = { appendLog: (_, t) => logs.push(t), dryRun: true };
  const project = { name: 'X', path: '.' };
  const view = (o) => async () => ({ status: 0, stdout: JSON.stringify({ number: 7, title: 'T', state: 'OPEN', headRefName: 'feat', baseRefName: 'main', isCrossRepository: false, ...o }), stderr: '' });
  assert.equal((await runPrFix(project, 's', 'x', opts, view())).outcome, 'échec');
  assert.equal((await runPrFix(project, 's', 7, { ...opts, provider: 'agy' }, view())).outcome, 'échec');
  assert.equal((await runPrFix(project, 's', 7, opts, view({ isCrossRepository: true }))).outcome, 'échec');
  assert.equal((await runPrFix(project, 's', 7, opts, view({ headRefName: 'a b' }))).outcome, 'échec');
  assert.equal((await runPrFix(project, 's', 7, opts, view())).outcome, 'simulation');
});
