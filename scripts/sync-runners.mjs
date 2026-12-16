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
import { renderRunner } from '../lib/onboard.mjs';
import { loadProjects } from '../lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** Synchronise ou compare le runner de chaque projet configuré par rapport au modèle. */
export function syncRunners({
  root = ROOT,
  projectsFile = path.join(root, 'projects.json'),
  checkOnly = false,
  targetId = null,
  log = console.log,
} = {}) {
  const template = fs.readFileSync(path.join(root, 'templates', 'run.mjs'), 'utf8');
  const projects = loadProjects(projectsFile);
  if (targetId && !projects.some((p) => p.id === targetId)) {
    throw new Error(`Erreur : projet « ${targetId} » introuvable dans projects.json.`);
  }

  let outdated = 0;
  for (const project of projects) {
    if (targetId && project.id !== targetId) continue;
    const dest = path.join(project.path, 'scripts', 'auto-improve', 'run.mjs');
    if (!fs.existsSync(dest)) {
      log(`[skip] ${project.id} : ${dest} absent`);
      continue;
    }

    const expected = renderRunner(template, project.name);
    const current = fs.readFileSync(dest, 'utf8');
    if (current === expected) {
      log(`[ok]   ${project.id} : à jour`);
      continue;
    }

    outdated += 1;
    if (checkOnly) {
      log(`[diff] ${project.id} : différent du modèle`);
    } else {
      fs.writeFileSync(dest, expected, 'utf8');
      log(`[maj]  ${project.id} : ${dest} mis à jour`);
    }
  }
  return { outdated };
}

function isCliEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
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
  }

  try {
    const { outdated } = syncRunners({ checkOnly, targetId });
    if (checkOnly && outdated > 0) process.exitCode = 1;
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
