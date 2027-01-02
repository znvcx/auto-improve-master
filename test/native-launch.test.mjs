import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { handleNativeLaunch } from '../lib/native-launch.mjs';

async function envoyer(dossier, { body = {}, headers = {}, activePaths = () => [],
  aide = '--remote-control\n--no-daemon', commande = 'moteur.exe', platform = 'win32' } = {}) {
  const appels = [];
  const reponse = await handleNativeLaunch({
    method: 'POST',
    headers: { host: 'localhost:4100', origin: 'http://localhost:4100', 'content-type': 'application/json', ...headers },
  }, {}, {
    port: 4100, platform, activePaths,
    readJsonBody: async () => ({ moteur: 'claude', mode: 'distant', dossier, ...body }),
    sendJson: (_res, status, data) => ({ status, ...data }),
    resolveCommand: () => commande,
    probe: async () => aide,
    launch: async (...args) => { appels.push(args); },
  });
  return { reponse, appels };
}

test('le POST transmet le dossier littéral et les arguments prédéfinis au terminal', async (t) => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-natif-'));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const dossier = path.join(fs.realpathSync(racine), "l'espace & [projet]");
  fs.mkdirSync(dossier);
  for (const [moteur, mode, args] of [
    ['claude', 'distant', ['--remote-control']],
    ['agy', 'distant', ['--remote-control']],
    ['codex', 'distant', ['remote-control', '--no-daemon']],
    ['codex', 'local', []],
  ]) {
    const { reponse, appels } = await envoyer(dossier, { body: { moteur, mode } });
    assert.equal(reponse.status, 202);
    assert.deepEqual(appels, [['moteur.exe', args, fs.realpathSync(dossier)]]);
  }
});

test('une requête refusée ne lance aucun terminal', async (t) => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-natif-'));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const dossier = path.join(fs.realpathSync(racine), 'sous-dossier');
  fs.mkdirSync(dossier);
  const alias = path.join(fs.realpathSync(racine), 'alias');
  fs.symlinkSync(dossier, alias, 'junction');
  const fichier = path.join(racine, 'fichier.txt');
  fs.writeFileSync(fichier, '');
  let verifications = 0;
  for (const [cible, options, statut] of [
    [dossier, { headers: { origin: 'http://127.0.0.1:4100' } }, 403],
    [dossier, { headers: { host: 'ailleurs:4100', origin: 'http://ailleurs:4100' } }, 403],
    [dossier, { body: { moteur: 'constructor' } }, 400],
    [dossier, { body: { mode: 'autre' } }, 400],
    [dossier, { body: { moteur: 'grok', mode: 'distant' } }, 422],
    [dossier, { body: { args: ['--help'] } }, 400],
    [fichier, {}, 400],
    ['dossier-relatif', {}, 400],
    [dossier, { aide: '--remote-control-session-name-prefix' }, 422],
    [dossier, { commande: null }, 404],
    [alias, { activePaths: () => [racine] }, 409],
    [dossier, { activePaths: () => [alias] }, 409],
    [dossier, { activePaths: () => ++verifications === 1 ? [] : [alias] }, 409],
  ]) {
    const { reponse, appels } = await envoyer(cible, options);
    assert.equal(reponse.status, statut);
    assert.deepEqual(appels, []);
  }
});

test('hors Windows, le POST fournit une commande pour le dossier choisi', async () => {
  const { reponse, appels } = await envoyer(process.cwd(), { platform: 'linux' });
  assert.equal(reponse.status, 200);
  assert.match(reponse.commande, /^cd -- .+ && claude --remote-control$/s);
  assert.deepEqual(appels, []);
});
