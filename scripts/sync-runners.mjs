#!/usr/bin/env node
// Synchronise scripts/auto-improve/run.mjs depuis templates/run.mjs vers les projets configurés.
//
// Usage :
//   node scripts/sync-runners.mjs --check          vérifie les différences sans rien écrire
//   node scripts/sync-runners.mjs                  met à jour tous les projets existants
//   node scripts/sync-runners.mjs --project <id>   met à jour un seul projet

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjects } from '../lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'templates', 'run.mjs'), 'utf8');
const PROJECTS = loadProjects(path.join(ROOT, 'projects.json'));

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const projIdx = args.indexOf('--project');
let targetId = null;
if (projIdx >= 0) {
  const nextArg = args[projIdx + 1];
  if (!nextArg || nextArg.startsWith('--')) {
    console.error('Erreur : --project requiert un identifiant de projet.');
    process.exit(1);
  }
  targetId = nextArg;
  if (!PROJECTS.some((p) => p.id === targetId)) {
    console.error(`Erreur : projet « ${targetId} » introuvable dans projects.json.`);
    process.exit(1);
  }
}

let outdated = 0;

for (const project of PROJECTS) {
  if (targetId && project.id !== targetId) continue;
  const dest = path.join(project.path, 'scripts', 'auto-improve', 'run.mjs');
  if (!fs.existsSync(dest)) {
    console.log(`[skip] ${project.id} : ${dest} absent`);
    continue;
  }

  const expected = TEMPLATE.replace('{{PROJECT_NAME}}', project.name);
  const current = fs.readFileSync(dest, 'utf8');
  if (current === expected) {
    console.log(`[ok]   ${project.id} : à jour`);
    continue;
  }

  outdated += 1;
  if (checkOnly) {
    console.log(`[diff] ${project.id} : différent du modèle`);
  } else {
    fs.writeFileSync(dest, expected, 'utf8');
    console.log(`[maj]  ${project.id} : ${dest} mis à jour`);
  }
}

if (checkOnly && outdated > 0) {
  process.exitCode = 1;
}
