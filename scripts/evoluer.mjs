#!/usr/bin/env node
// Auto-évolution : une IA propose une nouvelle consigne de méthode, le banc d'essai la départage avec l'actuelle.
// Elle n'est adoptée que si elle corrige plus de défauts sans rien casser. Seule cette consigne peut changer :
// ni le code d'AIM, ni ses garde-fous.
//
// Usage : npm run evoluer -- [--essais 2] [mêmes options que npm run banc]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODELS } from '../lib/agy-usage.mjs';
import { invokeReadOnlyAI } from '../lib/subagents.mjs';
import { isMain, parseArgs, runBench } from './banc.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, '.auto-improve', 'consigne.json');

/** La nouvelle consigne gagne si son total est meilleur et si elle ne casse pas plus de choses. */
export function wins(challenger, champion) {
  const sum = (list, fn) => list.reduce((n, r) => n + fn(r), 0);
  if (!challenger.length || [...challenger, ...champion].some((r) => r.quota)) return false;
  return sum(challenger, (r) => r.score) > sum(champion, (r) => r.score)
    && sum(challenger, (r) => r.casses.length) <= sum(champion, (r) => r.casses.length);
}

const proposal = (current, results) => `Tu améliores la consigne de MÉTHODE donnée à une IA qui corrige des défauts dans des projets de code (un audit, puis une correction par défaut, avec un test qui prouve chaque correction).

Consigne actuelle : ${current || '(aucune)'}

Résultats de la consigne actuelle sur un projet d'essai : ${results.map((r) => `${r.score} sur ${r.sur}, défauts manqués : ${Object.entries(r.defauts).filter(([, ok]) => !ok).map(([n]) => n).join(', ') || 'aucun'}, cassé : ${r.casses.join(', ') || 'rien'}`).join(' ; ')}.

Propose une consigne générale, valable pour n'importe quel projet, d'au plus 600 caractères, en français. Ne cite aucun nom de défaut, de fichier ou de projet : ce serait tricher. Réponds uniquement par le texte de la consigne.`;

if (isMain(import.meta.url)) {
  try {
    const { essais = 2, ...options } = parseArgs(process.argv.slice(2));
    let saved = { texte: '', historique: [] };
    try { saved = { ...saved, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* première évolution */ }
    const series = async (consigne) => {
      const list = [];
      for (let i = 0; i < essais; i++) list.push(await runBench({ ...options, consigne }));
      return list;
    };
    console.log(`Consigne actuelle, ${essais} essai(s) …`);
    const champion = await series(saved.texte);
    if (champion.some((r) => r.quota)) throw new Error('quota épuisé pendant la mesure : rien n’est changé');
    const provider = options.provider || 'claude';
    const reply = await invokeReadOnlyAI({ cwd: ROOT, provider, model: options.model || DEFAULT_MODELS[provider], prompt: proposal(saved.texte, champion) });
    const texte = String(reply?.text ?? reply ?? '').trim().slice(0, 800);
    if (!texte) throw new Error('aucune consigne proposée');
    console.log(`\nConsigne proposée :\n${texte}\n`);
    const challenger = await series(texte);
    const adopted = wins(challenger, champion);
    const scores = { actuelle: champion.map((r) => r.score), proposee: challenger.map((r) => r.score) };
    saved.historique = [...saved.historique, { date: new Date().toISOString(), texte, adoptee: adopted, ...scores }].slice(-30);
    if (adopted) saved.texte = texte;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, `${JSON.stringify(saved, null, 2)}\n`);
    console.log(`\nScores : actuelle ${scores.actuelle.join(', ')} ; proposée ${scores.proposee.join(', ')}. ${adopted ? 'Consigne adoptée.' : 'Consigne écartée.'}`);
  } catch (err) {
    console.error(`Erreur : ${err.message}`);
    process.exitCode = 1;
  }
}
