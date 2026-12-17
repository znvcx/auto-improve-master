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
