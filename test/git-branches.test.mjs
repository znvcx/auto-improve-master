import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BRANCH_RE, listBranches, validateCommitMessage, workBranch } from '../lib/git.mjs';
import { normalizeProjects, PROJECT_COLORS } from '../lib/projects.mjs';

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-branches-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('BRANCH_RE accepte les noms usuels et refuse les noms dangereux', () => {
  for (const ok of ['main', 'feature/x', 'release-1.2', 'a_b']) assert.ok(BRANCH_RE.test(ok), ok);
  for (const bad of ['', '-d', '--force', 'a..b', 'a//b', 'x@{1}', 'a b', 'fin/', 'fin.', 'a;rm', 'a'.repeat(101)]) {
    assert.ok(!BRANCH_RE.test(bad), `« ${bad} » doit être refusé`);
  }
});

test('workBranch retombe sur main sans branche définie', () => {
  assert.equal(workBranch({ branch: 'dev' }), 'dev');
  assert.equal(workBranch({}), 'main');
  assert.equal(workBranch(null), 'main');
  assert.equal(workBranch(undefined), 'main');
});

test('validateCommitMessage refuse les caractères nuls et applique le repli', () => {
  assert.deepEqual(validateCommitMessage('  feat: ok  ', 'repli'), { ok: true, message: 'feat: ok' });
  assert.deepEqual(validateCommitMessage('   ', 'repli'), { ok: true, message: 'repli' });
  assert.deepEqual(validateCommitMessage(null, 'repli'), { ok: true, message: 'repli' });
  assert.equal(validateCommitMessage('feat: ko\0suite', 'repli').ok, false);
  assert.equal(validateCommitMessage('\0', 'repli').ok, false);
});

test('listBranches inclut la branche courante même sans commit et recense les branches locales', async (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '-b', 'travail'], { cwd: dir });
  const vide = await listBranches(dir);
  assert.equal(vide.current, 'travail');
  assert.deepEqual(vide.local, ['travail']);
  assert.equal(vide.remoteDefault, '');

  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], { cwd: dir });
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('branch', 'autre');
  const res = await listBranches(dir);
  assert.equal(res.current, 'travail');
  assert.deepEqual([...res.local].sort(), ['autre', 'travail']);
});

test('listBranches ne plante pas hors dépôt git', async (t) => {
  const res = await listBranches(tmpDir(t));
  assert.equal(res.current, '');
  assert.deepEqual(res.local, []);
});

test('normalizeProjects refuse une branche invalide et fait tourner les couleurs', () => {
  assert.throws(() => normalizeProjects([{ id: 'a', path: '/a', branch: '--force' }], '/'), /branche invalide/);
  assert.throws(() => normalizeProjects([{ id: 'a', path: '/a', ynhBranch: 'a..b' }], '/'), /branche invalide/);
  const list = Array.from({ length: PROJECT_COLORS.length + 1 }, (_, i) => ({ id: `p${i}`, path: `/p${i}` }));
  const out = normalizeProjects(list, '/');
  assert.equal(out[PROJECT_COLORS.length].color, PROJECT_COLORS[0]);
  assert.equal(out[0].branch, 'main');
  const [keep] = normalizeProjects([{ id: 'k', path: '/k', color: '#000', branch: 'dev', deployType: 'yunohost' }], '/');
  assert.equal(keep.color, '#000');
  assert.equal(keep.branch, 'dev');
  assert.equal(keep.deployType, 'yunohost');
});
