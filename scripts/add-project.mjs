#!/usr/bin/env node
// Ajoute un projet à Auto-Improve Master.
//
// Usage :
//   npm run add-project -- <chemin> [--name "Nom affiché"] [--id identifiant] [--color #38bdf8] [--branch main] [--force]
//
// --force remplace scripts/auto-improve/{run.mjs,config.json,tasks.json} s'ils existent déjà.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onboardProject } from '../lib/onboard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function option(name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) {
    console.error(`Erreur : ${name} attend une valeur.`);
    process.exit(1);
  }
  args.splice(i, 2);
  return value;
}

const name = option('--name');
const id = option('--id');
const color = option('--color');
const branch = option('--branch');
const force = args.includes('--force');
const dir = args.find((a) => !a.startsWith('--'));

if (!dir) {
  console.error('Usage : npm run add-project -- <chemin du projet> [--name "Nom"] [--id id] [--color #hex] [--branch nom] [--force]');
  process.exit(1);
}
if (color && !/^#[0-9a-f]{3,8}$/i.test(color)) {
  console.error('Erreur : --color attend une couleur du type #38bdf8.');
  process.exit(1);
}

try {
  const { project, added, files, warnings } = onboardProject({
    toolRoot: ROOT, projectsFile: path.join(ROOT, 'projects.json'), dir, name, id, color, branch, force,
  });
  console.log(`\n${project.name} (${project.id}) — ${project.path}, branche ${project.branch || 'main'}`);
  for (const [file, status] of files) console.log(`  ${status.padEnd(9)} ${file}`);
  console.log(added ? '  ajouté    projects.json' : '  déjà dans projects.json');
  for (const w of warnings) console.log(`\n⚠ ${w}`);
  console.log(`
Étapes suivantes :
  1. Le plus simple : npm start, puis Configuration › Projets › Modifier pour relire les réglages.
     (Ou à la main : scripts/auto-improve/config.json et tasks.json dans ${project.path}.)
  2. Commite ces fichiers dans le projet : un cycle refuse de démarrer s'il reste des modifications.
  3. Lance ou recharge l'interface : npm start`);
} catch (err) {
  console.error(`Erreur : ${err.message}`);
  process.exit(1);
}
