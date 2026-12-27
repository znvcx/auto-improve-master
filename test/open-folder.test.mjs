import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openLocalFolder, resolveOpenFolderCommand } from '../lib/open-folder.mjs';

function makeFakeChild() {
  const child = new EventEmitter();
  child.unrefCalled = false;
  child.unref = () => { child.unrefCalled = true; };
  return child;
}

test('resolveOpenFolderCommand choisit la commande native selon le système', () => {
  assert.deepEqual(resolveOpenFolderCommand('C:\\projets\\demo', 'win32'), {
    cmd: 'explorer.exe',
    args: ['C:\\projets\\demo'],
  });
  assert.deepEqual(resolveOpenFolderCommand('/Users/demo/projet', 'darwin'), {
    cmd: 'open',
    args: ['/Users/demo/projet'],
  });
  assert.deepEqual(resolveOpenFolderCommand('/home/demo/projet', 'linux'), {
    cmd: 'xdg-open',
    args: ['/home/demo/projet'],
  });
});

test('openLocalFolder valide le chemin et lance le processus détaché sans shell', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aim-open-folder-'));
  try {
    let captured = null;
    const child = makeFakeChild();
    const res = await openLocalFolder(tmpDir, {
      spawnImpl(cmd, args, opts) {
        captured = { cmd, args, opts };
        return child;
      },
    });
    assert.equal(res.ok, true);
    assert.equal(captured.opts.detached, true);
    assert.equal(captured.opts.stdio, 'ignore');
    assert.equal(captured.opts.shell, undefined);
    assert.deepEqual(captured.args, [res.path]);
    assert.equal(child.unrefCalled, true);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('openLocalFolder rejette un chemin relatif ou invalide', async () => {
  await assert.rejects(() => openLocalFolder(''), (err) => err.status === 400);
  await assert.rejects(() => openLocalFolder('./relatif'), (err) => err.status === 400);
  await assert.rejects(() => openLocalFolder('C:\\bad\0path', { platform: 'win32' }), (err) => err.status === 400);
});

test('openLocalFolder rejette un dossier inexistant ou un fichier', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aim-open-folder-'));
  const filePath = path.join(tmpDir, 'note.txt');
  await fs.promises.writeFile(filePath, 'bonjour');
  try {
    await assert.rejects(() => openLocalFolder(path.join(tmpDir, 'absent')), (err) => err.status === 400);
    await assert.rejects(() => openLocalFolder(filePath), (err) => err.status === 400);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('openLocalFolder remonte une erreur 502 si la commande système échoue', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aim-open-folder-'));
  try {
    await assert.rejects(
      () => openLocalFolder(tmpDir, {
        spawnImpl() {
          const child = makeFakeChild();
          queueMicrotask(() => child.emit('error', new Error('ENOENT')));
          return child;
        },
      }),
      (err) => err.status === 502 && /ENOENT/.test(err.message),
    );
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});
