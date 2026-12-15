import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stageOf } from '../lib/mindmap.mjs';
import {
  addSubagent,
  deleteSubagent,
  moveSubagent,
  parseGeneratedSubagent,
  readSubagents,
  slugifyId,
  updateSubagent,
  writeSubagents,
} from '../lib/subagents.mjs';
import { applyToolUpdate, checkToolUpdate } from '../lib/updater.mjs';

test('slugifyId normalise les accents et caractères spéciaux', () => {
  assert.equal(slugifyId('Sécurité des entrées API !'), 'securite-des-entrees-api');
  assert.equal(slugifyId('   '), 'sous-agent');
});

test('CRUD et réordonnancement des sous-agents dans tasks.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-sa-'));
  try {
    await writeSubagents(dir, [
      { id: 'secu', area: 'sécurité', title: 'Sécurité', scope: 'fix', sensitive: true, focus: 'Vérifier les entrées.' },
    ]);

    const added = await addSubagent(dir, {
      area: 'tests',
      title: 'Tests unitaires critiques',
      scope: 'fix',
      sensitive: false,
      focus: 'Ajouter un test sur les fonctions critiques.',
    });
    assert.equal(added.subagent.id, 'tests-unitaires-critiques');
    assert.equal(added.list.length, 2);

    await assert.rejects(
      () => addSubagent(dir, { id: 'secu', area: 'sécurité', title: 'Doublon', focus: 'Test' }),
      /existe déjà/,
    );

    const moved = await moveSubagent(dir, 'tests-unitaires-critiques', 'up');
    assert.deepEqual(moved.list.map((s) => s.id), ['tests-unitaires-critiques', 'secu']);

    const updated = await updateSubagent(dir, 'secu', {
      id: 'secu',
      area: 'sécurité',
      title: 'Sécurité renforcée',
      scope: 'report',
      sensitive: true,
      focus: 'Auditer les routes.',
    });
    assert.equal(updated.subagent.scope, 'report');
    assert.equal(updated.subagent.title, 'Sécurité renforcée');

    await deleteSubagent(dir, 'tests-unitaires-critiques');
    const remaining = await readSubagents(dir);
    assert.equal(remaining.length, 1);

    await assert.rejects(() => deleteSubagent(dir, 'secu'), /dernier sous-agent/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseGeneratedSubagent extrait le JSON balisé et désambiguïse l’identifiant', () => {
  const raw = 'Voici la proposition :\n```json\n{"id":"secu","area":"sécurité","title":"Audit auth","scope":"report","sensitive":true,"focus":"Contrôler les jetons."}\n```';
  const parsed = parseGeneratedSubagent(raw, [{ id: 'secu' }]);
  assert.equal(parsed.id, 'secu-2');
  assert.equal(parsed.scope, 'report');
  assert.equal(parsed.sensitive, true);
  assert.equal(parsed.title, 'Audit auth');
});

test('checkToolUpdate gère un dossier hors git et détecte les commits en retard', async () => {
  const noGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-nogit-'));
  try {
    const res = await checkToolUpdate(noGitDir);
    assert.equal(res.supported, false);
  } finally {
    fs.rmSync(noGitDir, { recursive: true, force: true });
  }

  const fakeGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-git-'));
  fs.mkdirSync(path.join(fakeGitDir, '.git'));
  try {
    const mockRunner = async (_cmd, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') return { status: 0, stdout: 'main\n', stderr: '' };
      if (key === 'remote get-url origin') return { status: 0, stdout: 'https://github.com/znvcx/auto-improve-master.git\n', stderr: '' };
      if (key === 'fetch origin --quiet') return { status: 0, stdout: '', stderr: '' };
      if (key === 'rev-parse --short HEAD') return { status: 0, stdout: 'abc1234\n', stderr: '' };
      if (key === 'rev-parse --short origin/main') return { status: 0, stdout: 'def5678\n', stderr: '' };
      if (key === 'rev-list --count HEAD..origin/main') return { status: 0, stdout: '2\n', stderr: '' };
      if (key === 'rev-list --count origin/main..HEAD') return { status: 0, stdout: '0\n', stderr: '' };
      if (key.startsWith('status --porcelain')) return { status: 0, stdout: '', stderr: '' };
      if (key.startsWith('log --oneline')) return { status: 0, stdout: 'def5678 feat: nouveauté\n1112223 fix: bug\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const status = await checkToolUpdate(fakeGitDir, { runner: mockRunner });
    assert.equal(status.supported, true);
    assert.equal(status.behind, 2);
    assert.equal(status.canUpdate, true);
    assert.equal(status.commits.length, 2);
  } finally {
    fs.rmSync(fakeGitDir, { recursive: true, force: true });
  }
});

test('applyToolUpdate refuse si des modifications locales existent et exécute git pull sinon', async () => {
  const fakeGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-upd-'));
  fs.mkdirSync(path.join(fakeGitDir, '.git'));
  try {
    const dirtyRunner = async (_cmd, args) => {
      const key = args.join(' ');
      if (key === 'rev-parse --abbrev-ref HEAD') return { status: 0, stdout: 'main\n', stderr: '' };
      if (key === 'remote get-url origin') return { status: 0, stdout: 'https://github.com/znvcx/auto-improve-master.git\n', stderr: '' };
      if (key === 'fetch origin --quiet') return { status: 0, stdout: '', stderr: '' };
      if (key === 'rev-parse --short HEAD') return { status: 0, stdout: 'abc1234\n', stderr: '' };
      if (key === 'rev-parse --short origin/main') return { status: 0, stdout: 'def5678\n', stderr: '' };
      if (key === 'rev-list --count HEAD..origin/main') return { status: 0, stdout: '1\n', stderr: '' };
      if (key === 'rev-list --count origin/main..HEAD') return { status: 0, stdout: '0\n', stderr: '' };
      if (key.startsWith('status --porcelain')) return { status: 0, stdout: ' M server.mjs\n', stderr: '' };
      if (key.startsWith('log --oneline')) return { status: 0, stdout: 'def5678 feat\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    await assert.rejects(() => applyToolUpdate(fakeGitDir, { runner: dirtyRunner }), /modifications locales/);

    let pulled = false;
    const cleanRunner = async (_cmd, args) => {
      const key = args.join(' ');
      if (key === 'pull --ff-only origin main') {
        pulled = true;
        return { status: 0, stdout: 'Updating abc1234..def5678\n', stderr: '' };
      }
      if (key === 'scripts/sync-runners.mjs --check') return { status: 1, stdout: '[diff] demo\n', stderr: '' };
      if (key === 'rev-parse --abbrev-ref HEAD') return { status: 0, stdout: 'main\n', stderr: '' };
      if (key === 'remote get-url origin') return { status: 0, stdout: 'https://github.com/znvcx/auto-improve-master.git\n', stderr: '' };
      if (key === 'fetch origin --quiet') return { status: 0, stdout: '', stderr: '' };
      if (key === 'rev-parse --short HEAD') return { status: 0, stdout: pulled ? 'def5678\n' : 'abc1234\n', stderr: '' };
      if (key === 'rev-parse --short origin/main') return { status: 0, stdout: 'def5678\n', stderr: '' };
      if (key === 'rev-list --count HEAD..origin/main') return { status: 0, stdout: '1\n', stderr: '' };
      if (key === 'rev-list --count origin/main..HEAD') return { status: 0, stdout: '0\n', stderr: '' };
      if (key.startsWith('status --porcelain')) return { status: 0, stdout: '', stderr: '' };
      if (key.startsWith('log --oneline')) return { status: 0, stdout: 'def5678 feat\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const res = await applyToolUpdate(fakeGitDir, { runner: cleanRunner });
    assert.equal(pulled, true);
    assert.equal(res.updated, true);
    assert.equal(res.localSha, 'def5678');
    assert.equal(res.outdatedRunners, true);
  } finally {
    fs.rmSync(fakeGitDir, { recursive: true, force: true });
  }
});

test('mindmap stageOf reconnaît le nouveau format sous-agent X/Y', () => {
  const stage = stageOf({ kind: 'task' }, '\n=== Demo : sous-agent 3/10 ===\n[tests] Couvrir le calcul\n');
  assert.deepEqual(stage, { key: 'task-Couvrir le calcul', title: 'Couvrir le calcul', area: 'tests' });
});
