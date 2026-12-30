#!/usr/bin/env node
// Épreuve du réel d'un projet, lancée par le serveur dans son dossier.
// Usage : node epreuve.mjs --projet <id> --phase <avant|apres> [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTrial, trialConfig } from '../lib/epreuve.mjs';

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const phase = option('phase') === 'apres' ? 'apres' : 'avant';
const root = process.cwd();
const vitrine = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vitrine.json');
const config = trialConfig({ id: option('projet'), path: root }, vitrine);
const finish = (outcome, detail) => console.log(`\n=== Résultat : ${outcome} ===\n${detail}`);

console.log('Objectif : lancer l’application, la parcourir, l’attaquer sans rien modifier et chronométrer ses pages');
if (!config) finish('rien à faire', 'Aucune démonstration locale décrite pour ce projet (Vitrine, ou « epreuve » dans config.json).');
else if (args.includes('--dry')) console.log(`(simulation : ${config.url})`);
else {
  try {
    const result = await runTrial({ config, cwd: root, browserPath: process.env.AIM_NAVIGATEUR || '' });
    const file = path.join(root, '.auto-improve', 'epreuve.json');
    let all = {};
    try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* première épreuve */ }
    // Une nouvelle épreuve « avant » ouvre une nouvelle comparaison.
    if (phase === 'avant') all = {};
    all[phase] = result;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
    for (const c of result.constats) console.log(`- [${c.gravite}] ${c.titre}`);
    finish('constats', `${result.pages.length} page(s) parcourue(s), ${result.constats.length} problème(s), page la plus lente : ${result.plusLente} ms.`);
  } catch (err) {
    // Une démonstration qui ne démarre pas ne doit pas empêcher la Cure de continuer.
    finish('rien à faire', `Épreuve impossible : ${err.message}`);
  }
}
