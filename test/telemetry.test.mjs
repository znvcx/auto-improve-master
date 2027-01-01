// Être compté : rien ne part sans accord, seuls les champs annoncés partent, et le retrait efface l'installation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { createTelemetry } from '../lib/telemetry.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comptage-'));
const file = path.join(dir, 'sous-dossier', 'participation.json');
const received = [];
let answer = 200;
let during = null; // appelée pendant qu'un envoi est en route
let central;
let url;

before(async () => {
  central = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      received.push(JSON.parse(raw));
      during?.();
      res.writeHead(answer, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: answer === 200 }));
    });
  });
  await new Promise((r) => { central.listen(0, '127.0.0.1', r); });
  url = `http://127.0.0.1:${central.address().port}/`;
});
after(() => { central.close(); central.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { received.length = 0; answer = 200; during = null; fs.rmSync(file, { force: true }); });

const create = (over = {}) => createTelemetry({ app: 'essai', version: '1.2.3', file, url, ...over });
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => { setTimeout(r, 20); }); assert.ok(ok(), 'délai dépassé'); };

test('sans réponse : la question est à poser, et rien ne part', async () => {
  const t = create();
  assert.equal(t.status().ask, true);
  await t.sync();
  assert.equal(received.length, 0);
  assert.equal(fs.existsSync(file), false);
});

test('non : la question ne revient pas, rien ne part', async () => {
  const s = create().set(false);
  assert.deepEqual([s.ask, s.enabled], [false, false]);
  await create().sync();
  assert.equal(received.length, 0);
});

test('oui : un seul envoi par semaine, avec les seuls champs annoncés', async () => {
  const t = create();
  t.set(true);
  await until(() => t.status().lastSentAt);
  await t.sync();
  await create().sync();
  assert.equal(received.length, 1);
  const { instance, ...rest } = received[0];
  assert.match(instance, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.deepEqual(rest, { app: 'essai', version: '1.2.3' });
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), lastSentAt: new Date(Date.now() - 8 * 86400_000).toISOString() }));
  await t.sync();
  assert.equal(received.length, 2);
  assert.equal(received[1].instance, instance);
});

test('arrêt : l’installation demande son retrait, un nouvel accord prend un autre numéro', async () => {
  const t = create();
  t.set(true);
  await until(() => t.status().lastSentAt);
  t.set(false);
  await until(() => received.length === 2 && !JSON.parse(fs.readFileSync(file)).forget);
  assert.deepEqual(received[1], { instance: received[0].instance, retirer: true });
  t.set(true);
  await until(() => received.length === 3);
  assert.notEqual(received[2].instance, received[0].instance);
});

test('retrait depuis un autre processus pendant un envoi : l’installation est bien effacée', async () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ enabled: true, instance: '00000000-0000-4000-8000-000000000000' }));
  during = () => { during = null; fs.writeFileSync(file, JSON.stringify({ enabled: false })); };
  await create().sync();
  assert.equal(received.at(-1).retirer, true);
  assert.equal(create().status().enabled, false);
});

test('service en panne : le choix est gardé, le retrait est redemandé plus tard', async () => {
  answer = 500;
  const t = create();
  t.set(true);
  await until(() => received.length === 1);
  await t.sync();
  assert.deepEqual([t.status().enabled, t.status().lastSentAt], [true, null]);
  t.set(false);
  // Un envoi en panne encore en cours absorbe la demande suivante : on redemande jusqu'au résultat.
  await until(() => { t.sync(); return received.at(-1).retirer; });
  assert.ok(JSON.parse(fs.readFileSync(file)).forget);
  answer = 200;
  await until(() => { t.sync(); return !JSON.parse(fs.readFileSync(file)).forget; });
  assert.equal(received.at(-1).retirer, true);
});

test('adresse vide : ni question, ni envoi', async () => {
  const t = create({ url: '' });
  assert.deepEqual([t.status().available, t.status().ask], [false, false]);
  t.set(true);
  await t.sync();
  assert.equal(received.length, 0);
});

test('une coupure pendant l’enregistrement garde la réponse précédente', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-participation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cible = path.join(dir, 'participation.json');
  fs.writeFileSync(cible, JSON.stringify({ enabled: true, instance: 'abc' }));
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (f, data, o) => { write(f, String(data).slice(0, 5), o); throw new Error('coupure'); });
  assert.throws(() => createTelemetry({ app: 'essai', version: '1', file: cible, url: 'http://127.0.0.1:9/' }).set(false), /coupure/);
  t.mock.restoreAll();
  assert.equal(JSON.parse(fs.readFileSync(cible, 'utf8')).enabled, true);
  assert.deepEqual(fs.readdirSync(dir), ['participation.json']);
});

test('écritures concurrentes : un fichier temporaire unique évite ENOENT sur renameSync', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-telemetry-concurrent-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const cible = path.join(tmpDir, 'participation.json');
  const write = fs.writeFileSync;
  let interleaved = false;
  t.mock.method(fs, 'writeFileSync', (f, data, o) => {
    write(f, data, o);
    if (!interleaved) {
      interleaved = true;
      // Simule un autre processus qui écrit et renomme pendant l'écriture en cours.
      createTelemetry({ app: 'essai', version: '1', file: cible, url: '' }).set(false);
    }
  });
  createTelemetry({ app: 'essai', version: '1', file: cible, url: '' }).set(true);
  t.mock.restoreAll();
  assert.deepEqual(fs.readdirSync(tmpDir), ['participation.json']);
});
