import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { allowSleep, keepAwake } from '../lib/keep-awake.mjs';

/** Faux spawn : chaque appel crée un processus factice avec stdin et stderr. */
function fakeSpawn() {
  const procs = [];
  const spawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.cmd = cmd;
    proc.args = args;
    proc.written = [];
    proc.stdin = Object.assign(new EventEmitter(), { end: (data) => proc.written.push(data) });
    proc.stderr = new EventEmitter();
    procs.push(proc);
    return proc;
  };
  return { spawn, procs };
}

const opts = (spawn, logs = []) => ({ spawn, platform: 'win32', log: (...a) => logs.push(a.join(' ')) });

test('keepAwake lance un seul PowerShell tant que le précédent tourne', (t) => {
  t.after(allowSleep);
  const { spawn, procs } = fakeSpawn();
  keepAwake(opts(spawn));
  keepAwake(opts(spawn));
  assert.equal(procs.length, 1);
  assert.equal(procs[0].cmd, 'powershell');
  assert.deepEqual(procs[0].args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
});

test('keepAwake relance un PowerShell mort et signale son échec', (t) => {
  t.after(allowSleep);
  const { spawn, procs } = fakeSpawn();
  const logs = [];
  keepAwake(opts(spawn, logs));
  procs[0].stderr.emit('data', 'Add-Type refusé');
  procs[0].emit('exit', 1);
  assert.match(logs[0], /code 1.*Add-Type refusé/);
  keepAwake(opts(spawn, logs));
  assert.equal(procs.length, 2);
});

test('allowSleep libère le processus, et la sortie d’un ancien processus ne touche pas au nouveau', (t) => {
  t.after(allowSleep);
  const { spawn, procs } = fakeSpawn();
  const logs = [];
  keepAwake(opts(spawn, logs));
  allowSleep();
  assert.deepEqual(procs[0].written, ['\n']);
  keepAwake(opts(spawn, logs));
  assert.equal(procs.length, 2);
  procs[0].emit('exit', 0);
  keepAwake(opts(spawn, logs));
  assert.equal(procs.length, 2, 'le second processus reste suivi');
  assert.deepEqual(logs, []);
  allowSleep();
  allowSleep();
  assert.deepEqual(procs[1].written, ['\n']);
});

test('keepAwake ne lance rien hors de Windows', () => {
  const { spawn, procs } = fakeSpawn();
  keepAwake({ spawn, platform: 'linux' });
  assert.equal(procs.length, 0);
});

test('keepAwake n’empêche pas le programme de se terminer', { skip: process.platform !== 'win32' }, () => {
  const url = new URL('../lib/keep-awake.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import { keepAwake } from ${JSON.stringify(url)}; keepAwake();`], { timeout: 10000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0);
});
