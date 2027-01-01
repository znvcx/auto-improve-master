// AIM_ADMIN_TOKEN : rien n'agit sans jeton, et la vitrine s'ouvre avec une clé de lecture portée par l'adresse.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import { handleVitrineRoute, openVitrineKey, vitrineKey } from '../lib/vitrine-routes.mjs';

const TOKEN = 'jeton-de-test';
const ROOT = path.join(import.meta.dirname, '..');

function withToken(t, value = TOKEN) {
  const saved = process.env.AIM_ADMIN_TOKEN;
  process.env.AIM_ADMIN_TOKEN = value;
  t.after(() => {
    if (saved === undefined) delete process.env.AIM_ADMIN_TOKEN;
    else process.env.AIM_ADMIN_TOKEN = saved;
  });
}

function call(handler, port, method, url, headers = {}) {
  return new Promise((resolve) => {
    const req = Readable.from(method === 'GET' ? [] : ['{}']);
    Object.assign(req, {
      method, url, socket: { remoteAddress: '127.0.0.1' },
      headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers },
    });
    const res = new PassThrough();
    const sent = {};
    res.setHeader = (k, v) => { sent[k.toLowerCase()] = v; };
    res.writeHead = (status, more = {}) => {
      res.statusCode = status;
      for (const [k, v] of Object.entries(more)) sent[k.toLowerCase()] = v;
    };
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: sent, body }));
    handler(req, res);
  });
}

test('serveur : sans jeton, aucune action ni lecture de la vitrine ; la clé n’ouvre que la lecture', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-admin-'));
  const savedPilot = process.env.AIM_PILOT_FILE;
  process.env.AIM_PILOT_FILE = path.join(tmp, 'pilot.json');
  let handler;
  let port;
  const fake = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();
  t.after(() => {
    if (savedPilot === undefined) delete process.env.AIM_PILOT_FILE;
    else process.env.AIM_PILOT_FILE = savedPilot;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  try {
    await import(`../server.mjs?adminAuth=${Date.now()}`);
  } finally {
    fake.mock.restore();
    syncBuiltinESMExports();
  }
  withToken(t);
  const ask = (method, url, headers) => call(handler, port, method, url, headers);

  // Toute route POST du serveur est vérifiée, même ajoutée plus tard.
  const source = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const routes = [...new Set([...source.matchAll(/'POST' && url\.pathname === '(\/api\/[\w/-]+)'/g)].map((m) => m[1]))];
  assert.ok(routes.length > 15 && routes.includes('/api/run'), routes.join());
  for (const route of routes) assert.equal((await ask('POST', route)).status, 401, route);
  for (const route of ['/api/vitrine', '/vitrine', '/vitrine/', '/vitrine/assets/x.css', '/api/vitrine/pending/a/desk.webp']) {
    assert.equal((await ask('GET', route)).status, 401, route);
  }
  assert.equal((await ask('GET', '/api/health')).status, 200);
  // Le bon jeton mène jusqu'au gestionnaire.
  assert.notEqual((await ask('POST', '/api/pilot', { 'x-admin-token': TOKEN })).status, 401);

  const key = vitrineKey();
  assert.notEqual((await ask('GET', `/vitrine/~${key}/`)).status, 401);
  assert.notEqual((await ask('GET', `/api/vitrine/pending/a/desk.webp?cle=${key}`)).status, 401);
  assert.equal((await ask('GET', `/vitrine/~${key.slice(1)}a/`)).status, 401);
  assert.equal((await ask('GET', `/api/vitrine?cle=${key}`)).status, 401);
  assert.equal((await ask('POST', `/api/run?cle=${key}`)).status, 401);
});

test('clé : elle change avec le jeton, ne le contient pas, et disparaît sans lui', () => {
  const env = { AIM_ADMIN_TOKEN: TOKEN };
  const key = vitrineKey(env);
  assert.ok(key && !key.includes(TOKEN));
  assert.notEqual(vitrineKey({ AIM_ADMIN_TOKEN: 'autre' }), key);
  assert.equal(vitrineKey({}), '');
  assert.equal(openVitrineKey(new URL('http://x/vitrine/~/'), {}), false);
  const url = new URL(`http://x/vitrine/~${key}/assets/perso.css`);
  assert.equal(openVitrineKey(url, env), true);
  assert.equal(url.pathname, '/vitrine/assets/perso.css');
});

test('aperçu : la page, ses styles et leurs imports s’ouvrent depuis l’adresse à clé', async (t) => {
  withToken(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-apercu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(site, 'assets', 'palette.css'), 'b{}');
  const file = path.join(dir, 'vitrine.json');
  fs.writeFileSync(file, JSON.stringify({ site: { title: 'Essai', dir: site }, items: [] }));
  const ctx = {
    toolRoot: ROOT, file, dataDir: dir, getConfig: () => undefined, getProjects: () => [], readJsonBody: async () => ({}), isBusy: () => false, launch() {},
    sendJson: (res, status, data) => { res.writeHead(status); res.end(JSON.stringify(data)); },
  };
  const open = (address) => call((req, res) => {
    const url = new URL(address, 'http://x');
    assert.equal(openVitrineKey(url), true, address);
    return handleVitrineRoute(req, res, url, ctx);
  }, 1, 'GET', address);
  const page = `http://x/vitrine/~${vitrineKey()}/`;
  const html = await open(page);
  assert.equal(html.status, 200);
  assert.equal(html.headers['referrer-policy'], 'same-origin');
  // Comme un navigateur : chaque adresse de la page est relative à celle de la page, puis l'import à celle du style.
  const styles = [...html.body.matchAll(/href="(assets\/[^"?]+\.css)/g)].map((m) => new URL(m[1], page).href);
  assert.ok(styles.length);
  for (const address of [...styles, new URL('./palette.css', styles[0]).href]) assert.equal((await open(address)).status, 200, address);
});

test('interface : le lien « Aperçu » et les images portent la clé reçue', async () => {
  for (const cle of ['CLE', '']) {
    const el = () => ({ innerHTML: '', elements: {}, addEventListener(type, fn) { this[type] = fn; }, querySelector: () => null, querySelectorAll: () => [], showModal() {}, prepend() {} });
    const nodes = { 'vitrine-modal': { ...el(), querySelector: () => el() }, 'vitrine-body': el(), 'vitrine-nav': el(), 'btn-vitrine': el() };
    const item = { id: 'app', name: 'App', text: '', url: 'https://a.example/', color: '#123456', visible: true, capture: { mode: 'auto' } };
    let sent;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'vitrine.js'), 'utf8'), {
      document: { getElementById: (id) => nodes[id] ?? null, addEventListener() {}, querySelector: () => null },
      esc: String, adminTokenHeader: () => ({ 'X-Admin-Token': TOKEN }), setTimeout, console, URL,
      fetch: async (_url, options) => {
        sent = options;
        return { ok: true, json: async () => ({ cle, config: { site: { title: 'T', dir: 'd' }, publish: { type: 'none' }, items: [item] }, items: [{ id: 'app', shot: 1, commits: 0, pending: { shot: 2 } }], available: [], browser: true }) };
      },
    });
    await nodes['btn-vitrine'].click({});
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const html = nodes['vitrine-body'].innerHTML + nodes['vitrine-nav'].innerHTML;
    assert.equal(sent.headers['X-Admin-Token'], TOKEN);
    const base = cle ? '/vitrine/~CLE/' : '/vitrine/';
    assert.ok(html.includes(`href="${base}"`), html);
    assert.ok(html.includes(`class="vi-thumb" src="${base}assets/shots/app.webp`), html);
    assert.equal(html.includes('&cle=CLE'), Boolean(cle));
  }
});
