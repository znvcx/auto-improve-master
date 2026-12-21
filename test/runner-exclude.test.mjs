import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function makeGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-runner-excl-'));
  const git = (...args) => childProcess.execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.test');
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const a = 1;\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

test('runner : numstat et commit excluent .auto-improve/ même sans .gitignore', () => {
  const { dir, git } = makeGitRepo();
  try {
    fs.writeFileSync(path.join(dir, 'app.js'), 'export const a = 2;\nexport const b = 3;\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.auto-improve', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.auto-improve', 'state.json'), '{"last":1}\n'.repeat(20), 'utf8');
    fs.writeFileSync(path.join(dir, '.auto-improve', 'logs', 'run.log'), 'ligne\n'.repeat(30), 'utf8');

    git('add', '-A');
    const stat = git('diff', '--cached', '--numstat', '--', '.', ':(exclude).auto-improve').trim().split('\n').filter(Boolean);
    const lines = stat.reduce((n, l) => {
      const [a, d] = l.split('\t');
      return n + (Number(a) || 0) + (Number(d) || 0);
    }, 0);
    assert.equal(lines, 3); // 2 ajouts + 1 suppression dans app.js uniquement

    if (git('diff', '--cached', '--name-only', '--', '.auto-improve').trim()) {
      git('reset', '-q', '--', '.auto-improve');
    }
    git('commit', '-q', '-m', 'fix: test');

    const committed = git('show', '--name-only', '--pretty=format:', 'HEAD').trim().split('\n').filter(Boolean);
    assert.deepEqual(committed, ['app.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runner : aucune erreur quand .auto-improve/ est absent de l’index', () => {
  const { dir, git } = makeGitRepo();
  try {
    fs.writeFileSync(path.join(dir, 'app.js'), 'export const a = 4;\n', 'utf8');
    git('add', '-A');
    const staged = git('diff', '--cached', '--name-only', '--', '.auto-improve').trim();
    assert.equal(staged, '');
    git('commit', '-q', '-m', 'fix: sans auto-improve');
    const committed = git('show', '--name-only', '--pretty=format:', 'HEAD').trim().split('\n').filter(Boolean);
    assert.deepEqual(committed, ['app.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('templates/run.mjs et scripts/auto-improve/run.mjs excluent .auto-improve/ du numstat et du commit', () => {
  for (const rel of ['templates/run.mjs', 'scripts/auto-improve/run.mjs']) {
    const src = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.match(src, /git\('diff', '--cached', '--numstat', '--', '\.', ':\(exclude\)\.auto-improve'\)/);
    assert.match(src, /git\('diff', '--cached', '--name-only', '--', '\.auto-improve'\)\.trim\(\)/);
    assert.match(src, /git\('reset', '-q', '--', '\.auto-improve'\)/);
  }
});
