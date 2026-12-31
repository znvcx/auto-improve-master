import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadPilot, quotaView, savePilot } from '../lib/pilot.mjs';

test('quotaView : quota inconnu ou sans pourcentage', () => {
  assert.equal(quotaView(null, 'claude'), null);
  assert.equal(quotaView({ available: false }, 'claude'), null);
  assert.equal(quotaView({ available: true, fiveHour: {}, sevenDay: null }, 'claude'), null);
});

test('quotaView : pourcentages restants, plancher à 0 et marge minimale', () => {
  const view = quotaView({
    available: true,
    fiveHour: { usedPercent: 130, resetsAt: '2026-12-14T10:00:00Z', timeRemainingPercent: 40 },
    sevenDay: { usedPercent: 25 },
  }, 'claude');
  assert.equal(view.five.left, 0);
  assert.equal(view.five.timeLeft, 40);
  assert.equal(view.seven.left, 75);
  assert.equal(view.seven.resetsAt, null);
  assert.equal(view.headroom, 0);
});

test('quotaView : une seule fenêtre connue, l’autre ne limite pas', () => {
  const view = quotaView({ available: true, sevenDay: { usedPercent: 40 } }, 'codex');
  assert.equal(view.five, null);
  assert.equal(view.headroom, 60);
});

test('quotaView : agy lit les fenêtres tierces pour un modèle claude ou gpt', () => {
  const usage = {
    available: true,
    fiveHour: { usedPercent: 10 },
    sevenDay: { usedPercent: 10 },
    thirdPartyFiveHour: { usedPercent: 80 },
    thirdPartySevenDay: { usedPercent: 60 },
  };
  assert.equal(quotaView(usage, 'agy', 'Claude Sonnet').headroom, 20);
  assert.equal(quotaView(usage, 'agy', 'gpt-oss').headroom, 20);
  assert.equal(quotaView(usage, 'agy', 'gemini-pro').headroom, 90);
  assert.equal(quotaView(usage, 'claude', 'claude-sonnet').headroom, 90, 'seul agy est concerné');
});

test('loadPilot : fichier absent, illisible ou aux champs invalides', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aim-pilot-'));
  try {
    const defaults = { mode: 'off', keepAwake: false, lastRun: null, handled: [], launched: {} };
    assert.deepEqual(await loadPilot(path.join(dir, 'absent.json')), defaults);
    const broken = path.join(dir, 'broken.json');
    await fsp.writeFile(broken, '{pas du json');
    assert.deepEqual(await loadPilot(broken), defaults);
    const invalid = path.join(dir, 'invalid.json');
    await fsp.writeFile(invalid, JSON.stringify({ mode: 'turbo', lastRun: 'x', handled: 'x', launched: 3 }));
    assert.deepEqual(await loadPilot(invalid), defaults);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('savePilot : crée le dossier, garde les 50 derniers constats traités et se relit', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aim-pilot-'));
  try {
    const file = path.join(dir, 'sous', 'dossier', 'pilot.json');
    const handled = Array.from({ length: 80 }, (_, i) => `k${i}`);
    await savePilot(file, { mode: 'auto', lastRun: { at: 1 }, handled, launched: { k79: 12 } });
    const loaded = await loadPilot(file);
    assert.equal(loaded.mode, 'auto');
    assert.deepEqual(loaded.lastRun, { at: 1 });
    assert.equal(loaded.handled.length, 50);
    assert.equal(loaded.handled[0], 'k30');
    assert.equal(loaded.handled.at(-1), 'k79');
    assert.deepEqual(loaded.launched, { k79: 12 });
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('savePilot : écritures simultanées dans l’ordre, et l’ancien fichier survit à une coupure', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aim-pilot-'));
  try {
    const file = path.join(dir, 'pilot.json');
    const settings = (i) => ({ mode: 'auto', keepAwake: false, lastRun: { i, texte: 'x'.repeat(i % 2 ? 50_000 : 10) }, handled: [], launched: {} });
    await Promise.all(Array.from({ length: 12 }, (_, i) => savePilot(file, settings(i))));
    assert.equal((await loadPilot(file)).lastRun.i, 11);
    const write = fsp.writeFile;
    t.mock.method(fsp, 'writeFile', async (target, data) => { await write(target, String(data).slice(0, 10)); throw new Error('coupure'); });
    await assert.rejects(savePilot(file, settings(12)), /coupure/);
    t.mock.restoreAll();
    assert.equal((await loadPilot(file)).lastRun.i, 11);
    assert.deepEqual(await fsp.readdir(dir), ['pilot.json']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
