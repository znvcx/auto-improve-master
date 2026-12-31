// Profil de projet : la première passe de templates/run.mjs détermine le type, puis adapte le catalogue.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { autoUpdateRunner, renderRunner } from '../lib/onboard.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const TEMPLATE = path.join(ROOT, 'templates', 'run.mjs');
const TASKS = [
  { id: 'secu-acces', area: 'sécurité', title: 'Accès', focus: 'Droits.' },
  { id: 'interface', area: 'interface', title: 'Interface', focus: 'Libellés.' },
];
const PROFILE = {
  type: 'site statique',
  resume: 'Une page vitrine.',
  taches: {
    'secu-acces': { pertinent: false, raison: 'Aucun compte ni serveur.', precision: '' },
    interface: { pertinent: true, raison: 'Il y a une page.', precision: 'Regarde index.html.' },
  },
};

function makeProject(t, runner = fs.readFileSync(TEMPLATE, 'utf8')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-profil-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const auto = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(auto, { recursive: true });
  fs.writeFileSync(path.join(auto, 'run.mjs'), runner);
  fs.writeFileSync(path.join(auto, 'tasks.json'), JSON.stringify(TASKS));
  fs.writeFileSync(path.join(auto, 'config.json'), JSON.stringify({ name: 'Vitrine', stack: 'à préciser', contextFile: 'README.md', protected: [], protectedText: 'rien', checks: [] }));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Bonjour</h1>\n');
  fs.writeFileSync(path.join(dir, 'app.js'), 'const a = 1;\n');
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  fs.mkdirSync(path.join(dir, '.auto-improve'));
  const engine = String.raw`
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    const say = (text) => console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));
    if (prompt.includes('PROFILEUR')) {
      fs.appendFileSync('.auto-improve/profilages.txt', 'x');
      say(process.env.FAKE_PROFILE);
    } else {
      fs.writeFileSync('.auto-improve/prompt.txt', prompt);
      if (process.env.FAKE_EDIT) fs.writeFileSync('app.js', process.env.FAKE_EDIT);
    }
  `;
  const preload = path.join(dir, '.auto-improve', 'moteur.cjs');
  fs.writeFileSync(preload, `const cp = require('node:child_process');
const { spawn, spawnSync } = cp;
cp.spawnSync = (cmd, args, opts) => (cmd === 'claude' ? { status: 0 } : cmd === 'gh' ? { status: 1, stdout: '', stderr: '' } : spawnSync(cmd, args, opts));
cp.spawn = (cmd, args, opts) => (cmd === 'claude' ? spawn(process.execPath, ['-e', ${JSON.stringify(engine)}], opts) : spawn(cmd, args, opts));
require('node:module').syncBuiltinESMExports();`);

  const run = (env = {}, args = []) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AIM_')));
    return spawnSync(process.execPath, ['--require', preload, 'scripts/auto-improve/run.mjs', ...args], {
      cwd: dir, encoding: 'utf8', timeout: 30_000, env: { ...clean, FAKE_PROFILE: JSON.stringify(PROFILE), ...env },
    });
  };
  const read = (name) => fs.readFileSync(path.join(dir, '.auto-improve', name), 'utf8');
  return { dir, git, run, read };
}

test('la première passe profile le projet, saute le sous-agent sans objet et précise les autres', (t) => {
  const s = makeProject(t);
  const res = s.run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Type détecté : site statique/);
  assert.match(res.stdout, /\[interface\] Interface/);
  const prompt = s.read('prompt.txt');
  assert.match(prompt, /site statique\. Une page vitrine\./);
  assert.match(prompt, /Précision pour ce projet : Regarde index\.html\./);
  assert.match(prompt, /pas de fichier de description/);
  assert.match(prompt, /Vérifie avec : node --check/);
  assert.equal(s.git('status', '--porcelain'), '');

  // La passe suivante réutilise le profil.
  assert.equal(s.run().status, 0);
  assert.equal(s.read('profilages.txt'), 'x');
  assert.match(s.run({}, ['--list']).stdout, /secu-acces.*sans objet ici : Aucun compte ni serveur\./);
});

test('un changement de structure refait le profil', (t) => {
  const s = makeProject(t);
  assert.equal(s.run().status, 0);
  fs.writeFileSync(path.join(s.dir, 'package.json'), '{"dependencies":{"express":"1"}}\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'serveur');
  assert.equal(s.run().status, 0);
  assert.equal(s.read('profilages.txt'), 'xx');
});

test('un profil illisible laisse tout le catalogue actif sans faire échouer la passe', (t) => {
  const s = makeProject(t);
  const res = s.run({ FAKE_PROFILE: 'aucune idée' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /\[sécurité\] Accès/);
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'profile.json')), false);
});

test('profilage désactivé : aucune analyse', (t) => {
  const s = makeProject(t);
  const res = s.run({ AIM_PROFILE: '0' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'profilages.txt')), false);
});

test('sans vérification configurée, une erreur de syntaxe est refusée', (t) => {
  const s = makeProject(t);
  const res = s.run({ FAKE_EDIT: 'const a = ;\n' });
  assert.match(res.stdout, /node --check en échec/);
  assert.equal(s.git('log', '-1', '--format=%s').trim(), 'base');
  assert.equal(s.git('status', '--porcelain'), '');
});

test('un fichier déjà refusé par node --check ne bloque pas la passe', (t) => {
  const s = makeProject(t);
  fs.writeFileSync(path.join(s.dir, 'app.js'), 'const vue = <div />;\n');
  s.git('commit', '-q', '-am', 'jsx');
  const res = s.run({ FAKE_EDIT: 'const vue = <main />;\n' });
  assert.match(res.stdout, /Résultat : commit/, res.stdout + res.stderr);
  assert.equal(s.git('status', '--porcelain'), '');
});

test('un ancien runner est mis à jour et commité seul, sauf modifications en cours', async (t) => {
  const s = makeProject(t, '#!/usr/bin/env node\n// ancien\n// AIM_RUNNER_V2\n');
  fs.writeFileSync(path.join(s.dir, 'index.html'), 'en cours\n');
  assert.equal(await autoUpdateRunner(ROOT, s.dir, 'Vitrine'), false);
  s.git('checkout', '--', 'index.html');

  const hook = path.join(s.dir, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await assert.rejects(autoUpdateRunner(ROOT, s.dir, 'Vitrine'), /commit refusé/);
  assert.equal(s.git('status', '--porcelain'), '', 'un commit refusé ne laisse rien derrière lui');
  fs.rmSync(hook);

  assert.equal(await autoUpdateRunner(ROOT, s.dir, 'Vitrine'), true);
  assert.equal(s.git('show', '--name-only', '--format=', 'HEAD').trim(), 'scripts/auto-improve/run.mjs');
  assert.equal(s.read('../scripts/auto-improve/run.mjs'), renderRunner(fs.readFileSync(TEMPLATE, 'utf8'), 'Vitrine'));
  assert.equal(await autoUpdateRunner(ROOT, s.dir, 'Vitrine'), false);
});
