#!/usr/bin/env node
// Vérifie que ce poste a tout ce qu'il faut pour Auto-Improve Master, sans rien modifier.
// Les mêmes contrôles s'affichent dans l'interface : Configuration › Prérequis.
//   npm run doctor

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerStatus } from '../lib/onboard.mjs';
import { loadProjects } from '../lib/projects.mjs';
import { checkPrerequisites, claudeTrustStatus } from '../lib/setup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

let problems = 0;
const ICON = { ok: '✓', warn: '⚠', bad: '✗', off: '·' };

console.log('\nPoste');
for (const item of await checkPrerequisites()) {
  if (item.level === 'bad') problems += 1;
  console.log(`  ${ICON[item.level]} ${item.label} : ${item.detail}`);
  if (item.help && item.level !== 'ok' && item.level !== 'off') {
    console.log(`      ${item.help.text}${item.help.url ? ` ${item.help.url}` : ''}`);
    if (item.help.command) for (const l of item.help.command.split('\n')) console.log(`        ${l}`);
  }
}

console.log('\nProjets');
let projects = [];
try {
  projects = loadProjects(path.join(ROOT, 'projects.json'));
} catch (err) {
  problems += 1;
  console.log(`  ✗ ${err.message}`);
}
if (!projects.length) console.log('  · aucun projet : ajoute-en un dans Configuration › Projets (npm start), ou avec npm run add-project -- <chemin>');

for (const p of projects) {
  const label = `${p.name} (${p.path})`;
  const fail = (msg) => { problems += 1; console.log(`  ✗ ${label} : ${msg}`); };
  if (!fs.existsSync(p.path)) { fail('dossier introuvable'); continue; }
  const runner = runnerStatus(ROOT, p.path, p.name);
  if (runner === 'absent') { fail('non préparé (Configuration › Projets › Modifier › Enregistrer)'); continue; }
  const git = (...a) => spawnSync('git', a, { cwd: p.path, encoding: 'utf8', windowsHide: true });
  if (git('rev-parse', '--git-dir').status !== 0) { fail('pas un dépôt git'); continue; }
  // symbolic-ref lit la branche même sans commit ; vide si HEAD est détachée.
  const b = git('symbolic-ref', '--short', '-q', 'HEAD').stdout.trim() || 'HEAD détachée';
  const notes = [];
  if (b !== p.branch) notes.push(`sur « ${b} » au lieu de « ${p.branch} » (basculé automatiquement au lancement si l'arbre est propre)`);
  if (runner === 'ancien') notes.push('runner à mettre à jour (Configuration › Projets)');
  if (claudeTrustStatus(p.path) === false) notes.push(`dossier non approuvé par Claude Code : ouvre un terminal dedans, lance « claude » une fois et accepte la confiance (sinon .claude/settings.json est ignoré)`);
  console.log(notes.length ? `  ⚠ ${label} : ${notes.join(' ; ')}` : `  ✓ ${label}, branche ${p.branch}`);
}

console.log(problems ? `\n${problems} problème(s) à corriger.\n` : '\nTout est prêt : npm start\n');
process.exitCode = problems ? 1 : 0;
