import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as httpSecurity from '../lib/http-security.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('securityHeaders renvoie les en-têtes CSP, nosniff et anti-framing adaptés aux HTML et à l’API', () => {
  assert.equal(typeof httpSecurity.securityHeaders, 'function');

  const htmlHeaders = httpSecurity.securityHeaders({ html: true });
  assert.equal(htmlHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(htmlHeaders['X-Frame-Options'], 'DENY');
  assert.match(htmlHeaders['Content-Security-Policy'], /\bdefault-src 'self'/);
  assert.match(htmlHeaders['Content-Security-Policy'], /\bstyle-src 'self' 'unsafe-inline'/);
  assert.match(htmlHeaders['Content-Security-Policy'], /\bimg-src 'self' data:/);
  assert.match(htmlHeaders['Content-Security-Policy'], /\bframe-ancestors 'none'/);
  assert.doesNotMatch(htmlHeaders['Content-Security-Policy'], /\bscript-src[^;]*'unsafe-inline'/);

  const apiHeaders = httpSecurity.securityHeaders();
  assert.equal(apiHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(apiHeaders['X-Frame-Options'], 'DENY');
  assert.match(apiHeaders['Content-Security-Policy'], /\bdefault-src 'none'/);
  assert.match(apiHeaders['Content-Security-Policy'], /\bframe-ancestors 'none'/);
});

test('les pages HTML n’ont aucun script inline et référencent des fichiers existants', () => {
  for (const name of ['index.html', 'about.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'public', name), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
    assert.ok(scripts.length > 0, `${name} doit charger au moins un script`);
    for (const [, attrs] of scripts) {
      const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
      assert.ok(srcMatch, `${name} ne doit contenir aucun script inline`);
      const target = path.join(ROOT, 'public', srcMatch[1].replace(/^\/+/, ''));
      assert.ok(fs.existsSync(target), `${srcMatch[1]} référencé dans ${name} doit exister`);
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${name} ne doit contenir aucun gestionnaire d’événement inline`);
  }
});

test('server.mjs applique securityHeaders sur toutes les réponses HTTP', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const writeHeads = [...src.matchAll(/res\.writeHead\([^)]*\{[\s\S]*?\}\s*\)/g)];
  assert.ok(writeHeads.length >= 4, 'server.mjs doit avoir au moins 4 chemins writeHead');
  for (const [block] of writeHeads) {
    assert.match(block, /\bsecurityHeaders\(/, `writeHead sans securityHeaders : ${block}`);
  }
});
