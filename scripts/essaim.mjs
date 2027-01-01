#!/usr/bin/env node
// Essaim : plusieurs corrections d'une Cure en même temps, chacune dans un atelier (copie de travail git jetable).
// Lancé par le serveur dans le dossier du projet. Les travaux livrés sont intégrés un par un : fusion, vérifications, commit.
// Un défaut critique, ou qui a déjà résisté, passe en tournoi : plusieurs moteurs le corrigent, et chaque solution
// doit passer les tests écrits par les autres.
//
// Usage : node essaim.mjs --agents <n> [--tournoi claude,codex] --provider <p> --model <m> [--review <p> --review-model <m>] [--dry]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cureTreats } from '../lib/queue.mjs';

const RUNNER = 'scripts/auto-improve/run.mjs';
const SEVERITIES = ['critique', 'haute', 'moyenne', 'basse'];

/** Constats de la prochaine vague : les plus graves d'abord, jamais deux dans le même fichier. */
export function pickWave(constats, agents, min = 'basse') {
  const open = constats.filter((c) => c.etat === 'ouvert' && cureTreats(c, min))
    .sort((a, b) => a.essais - b.essais || SEVERITIES.indexOf(a.gravite) - SEVERITIES.indexOf(b.gravite));
  const files = new Set();
  const wave = [];
  for (const c of open) {
    const file = String(c.fichier || c.id).replace(/:\d.*$/, '').trim().toLowerCase();
    if (files.has(file)) continue;
    files.add(file);
    wave.push(c);
    if (wave.length >= agents) break;
  }
  // Agents encore libres : ils prennent d'autres défauts des mêmes fichiers. En cas de conflit, le travail est refait sans compter d'essai.
  for (const c of open) if (wave.length < agents && !wave.includes(c)) wave.push(c);
  return wave;
}

/** Un tournoi coûte un moteur de plus par défaut : réservé aux cas critiques ou qui ont déjà échoué. */
export const deservesTournament = (c, engines) => engines.length > 1 && (c?.gravite === 'critique' || c?.essais > 0);

/**
 * Travaux d'une vague. Un tournoi porte sur un seul défaut : les autres agents continuent sur les suivants,
 * pour qu'un défaut difficile ne prenne pas toute la vague.
 */
export function planJobs(wave, engines, agents, provider) {
  if (!deservesTournament(wave[0], engines)) return wave.map((c) => ({ c, p: provider, tournoi: false }));
  const rivals = engines.slice(0, Math.max(2, Math.min(3, agents - 1)));
  return [
    ...rivals.map((p) => ({ c: wave[0], p, tournoi: true })),
    ...wave.slice(1, 1 + Math.max(0, agents - rivals.length)).map((c) => ({ c, p: provider, tournoi: false })),
  ];
}

/** Meilleure livraison : celle qui passe le plus de tests des autres, puis la plus courte. */
export function pickWinner(entries) {
  return [...entries].sort((a, b) => b.points - a.points || a.lignes - b.lignes)[0] ?? null;
}

/** Une ligne d'un agent : les marqueurs lus par le serveur passent tels quels, le reste est préfixé. */
export function relayLine(tag, line) {
  if (line.includes('__AIM_USAGE__ ') || line.includes('__AIM_QUOTA__ ') || line.includes('__AIM_MOTIF__ ')) return line;
  return `[${tag}] ${line.replace(/^=== (Résultat : .*) ===$/, '→ $1')}`;
}

/** Les correctifs refusés d'un atelier rejoignent ceux du projet : l'atelier est effacé juste après. */
export function keepRefused(shop, root, folder = 'patches') {
  const dir = (base) => path.join(base, '.auto-improve', folder);
  let names;
  try { names = fs.readdirSync(dir(shop)); } catch { return 0; }
  fs.mkdirSync(dir(root), { recursive: true });
  for (const name of names) fs.copyFileSync(path.join(dir(shop), name), path.join(dir(root), name));
  return names.filter((n) => n.endsWith('.patch')).length;
}

/** Travail livré mais pas intégré : gardé parmi les correctifs refusés, d'où il peut être retenté. */
export function keepDelivered(out, root, { constat, provider, model, reason }) {
  const dir = path.join(root, '.auto-improve', 'patches');
  const id = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-cure-${constat.id}`.replace(/[^A-Za-z0-9_-]/g, '-');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(out, 'travail.patch'), path.join(dir, `${id}.patch`));
  fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify({
    id, taskId: `cure-${constat.id}`, issue: null, title: constat.titre, date: new Date().toISOString(), reason, output: '', provider, model,
  }, null, 2)}\n`);
  return id;
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const root = process.cwd();
  const agents = Math.max(1, Math.min(6, Number(option('agents')) || 3));
  const provider = option('provider') || 'claude';
  const review = option('review');
  const engines = [...new Set([provider, ...(option('tournoi') || '').split(',').filter(Boolean)])].slice(0, 3);
  const children = new Set();
  let skipped = false;
  if (process.channel) {
    process.on('message', (m) => {
      if (m !== 'passer-etape') return;
      skipped = true;
      for (const c of children) if (c.connected) c.send(m);
    });
    process.channel.unref();
  }

  const run = (cwd, runArgs, { tag = '', env = {}, quiet = false } = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [RUNNER, ...runArgs], { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    children.add(child);
    let text = '';
    const relay = (stream) => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (c) => {
        text += c;
        buf += c;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          if (!quiet) console.log(tag ? relayLine(tag, buf.slice(0, nl)) : buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      stream.on('end', () => { if (buf && !quiet) console.log(tag ? relayLine(tag, buf) : buf); });
    };
    relay(child.stdout);
    relay(child.stderr);
    child.on('error', (err) => { children.delete(child); resolve({ code: 1, text: err.message }); });
    child.on('close', (code) => { children.delete(child); resolve({ code: code ?? 1, text }); });
  });
  const finish = (outcome, detail) => {
    console.log(`\n=== Résultat : ${outcome} ===\n${detail}`);
    if (outcome === 'échec' || outcome === 'quota épuisé') process.exitCode = 1;
  };
  const engineArgs = (p) => {
    const model = p === provider ? option('model') : null;
    // Un moteur ne se relit pas lui-même : le relecteur devient l'auteur habituel.
    const reviewer = review && (review === p ? provider : review);
    return ['--provider', p, ...(model ? ['--model', model] : []),
      ...(reviewer ? ['--review', reviewer, ...(reviewer === review && option('review-model') ? ['--review-model', option('review-model')] : [])] : [])];
  };

  let cure;
  try { cure = JSON.parse(fs.readFileSync(path.join(root, '.auto-improve', 'cure.json'), 'utf8')); } catch { cure = { constats: [] }; }
  const wave = pickWave(cure.constats, agents, process.env.AIM_CURE_GRAVITE || 'moyenne');
  if (args.includes('--dry')) return console.log(`(simulation : ${wave.length} correction(s) en parallèle)`);
  if (!wave.length) return finish('rien à faire', 'Cure : plus aucun constat ouvert.');

  const jobs = planJobs(wave, engines, agents, provider);
  const rivals = jobs.filter((j) => j.tournoi);
  const others = jobs.filter((j) => !j.tournoi);
  if (rivals.length) console.log(`Tournoi sur « ${wave[0].titre} » : ${rivals.map((j) => j.p).join(', ')}.`);
  if (others.length) console.log(`Essaim de ${others.length} agent(s) : ${others.map((j) => j.c.titre).join(' ; ')}.`);

  const shops = [];
  const shared = [];
  try {
    for (const job of jobs) {
      // Le premier atelier vérifie que les tests passent hors du dossier du projet ; les autres sont identiques.
      const r = await run(root, ['--atelier', 'ouvrir', '--proprietaire', String(process.pid), ...(shops.length ? [] : ['--verifier'])], { quiet: true });
      const dir = r.text.match(/^ATELIER (.+)$/m)?.[1]?.trim();
      if (r.code !== 0 || !dir) {
        if (shops.length) break; // on continue avec les ateliers déjà ouverts
        console.log(`Travail en parallèle impossible ici (${r.text.match(/Erreur : (.+)/)?.[1] ?? 'atelier refusé'}) : une correction à la fois.\n`);
        const single = await run(root, ['--cure', 'suivant', ...engineArgs(provider)]);
        process.exitCode = single.code;
        return;
      }
      Object.assign(job, { dir, out: path.join(dir, '.auto-improve', 'livraison') });
      shops.push(dir);
      fs.writeFileSync(path.join(dir, '.auto-improve', 'cible.json'), JSON.stringify(job.c));
    }
    const active = jobs.filter((j) => j.dir);
    // Le plafond de tokens restant est partagé entre les agents.
    const share = Math.floor((Number(process.env.AIM_TOKENS_MAX) || 0) / Math.max(1, active.length));
    const ledger = path.join(root, '.auto-improve', `tokens-${process.pid}`);
    const ledgerFile = (i) => path.join(ledger, `agent-${i + 1}.json`);
    if (share) {
      fs.mkdirSync(ledger, { recursive: true });
      shared.push(ledger);
      active.forEach((_, i) => fs.writeFileSync(ledgerFile(i), '{"frais":0,"fini":false}'));
    }
    // Un agent terminé libère ce qu'il n'a pas dépensé.
    const release = (i) => {
      if (!share) return;
      try { fs.writeFileSync(ledgerFile(i), JSON.stringify({ ...JSON.parse(fs.readFileSync(ledgerFile(i), 'utf8')), fini: true })); } catch { /* sa part reste comptée en entier */ }
    };
    await Promise.all(active.map((job, i) => run(job.dir, ['--cible', '.auto-improve/cible.json', ...engineArgs(job.p)], {
      tag: job.tournoi ? job.p : `agent ${i + 1}`,
      env: { AIM_BRANCH: 'HEAD', AIM_BASELINE: '0', AIM_LIVRAISON: job.out, AIM_TOKENS_MAX: share ? String(share) : '', AIM_TOKENS_COMMUN: share ? ledgerFile(i) : '', AIM_DIRECT_ISSUE_PROMPT: '' },
    }).then(() => release(i))));
    // Travail interrompu (quota, étape passée) : gardé lui aussi, avant que les ateliers soient effacés.
    for (const job of active) {
      try { keepRefused(job.dir, root, 'sauvegardes'); } catch (err) { console.log(`[avertissement] Travail interrompu non conservé : ${err.message}`); }
    }
    if (skipped) return console.log('=== Résultat : étape passée ===');

    const read = (job) => { try { return JSON.parse(fs.readFileSync(path.join(job.out, 'resultat.json'), 'utf8')); } catch { return null; } };
    const delivered = active.map((job) => ({ job, result: read(job) })).filter((d) => d.result);
    for (const job of active) {
      if (read(job)?.entry.outcome === 'livré') continue;
      try { keepRefused(job.dir, root); } catch (err) { console.log(`[avertissement] Correctif refusé non conservé : ${err.message}`); }
    }
    const contest = delivered.filter((d) => d.job.tournoi);
    const ready = contest.filter((d) => d.result.entry.outcome === 'livré');
    let champion = ready[0] ?? contest[0];
    if (ready.length > 1) {
      console.log('\nÉpreuve croisée : chaque solution passe les tests des autres …');
      for (const a of ready) {
        a.points = 0;
        for (const b of ready) {
          const tests = path.join(b.job.out, 'tests.json');
          if (a === b || !Object.keys(JSON.parse(fs.readFileSync(tests, 'utf8'))).length) continue;
          const r = await run(a.job.dir, ['--croiser', path.join(a.job.out, 'travail.patch'), '--tests', tests], { quiet: true });
          console.log(`- ${a.job.p} ${r.code === 0 ? 'passe' : 'ne passe pas'} les tests de ${b.job.p}`);
          if (r.code === 0) a.points += 1;
        }
        a.lignes = a.result.lignes ?? 0;
      }
      champion = pickWinner(ready);
      console.log(`Solution retenue : ${champion.job.p}.`);
    }
    const losers = contest.filter((d) => d !== champion);
    const order = [...(champion ? [champion] : []), ...delivered.filter((d) => !d.job.tournoi), ...losers];

    const outcomes = [];
    const missed = [];
    for (const d of order) {
      const lost = losers.includes(d);
      const r = await run(root, ['--integrer', d.job.out, ...(lost ? ['--perdant'] : [])], { tag: 'intégration' });
      const outcome = r.text.match(/^=== Résultat : (.+) ===\s*$/m)?.[1] ?? 'échec';
      outcomes.push(outcome);
      const reason = r.text.match(/^Erreur : (.+)$/m)?.[1] ?? r.text.match(/^=== Résultat : .+ ===\s*\n(.+)$/m)?.[1] ?? 'Intégration impossible.';
      if (!lost && outcome === 'échec') missed.push(`« ${d.job.c.titre} » (${reason.replace(/ : retour arrière\.$|\.$/, '')})`);
      if (lost || outcome === 'commit' || d.result.entry.outcome !== 'livré') continue;
      try {
        const id = keepDelivered(d.job.out, root, { constat: d.job.c, provider: d.job.p, model: d.job.p === provider ? option('model') ?? null : null, reason });
        console.log(`Correction non intégrée, conservée : .auto-improve/patches/${id}.patch`);
      } catch (err) { console.log(`[avertissement] Correction non conservée : ${err.message}`); }
    }
    const count = (o) => outcomes.filter((x) => x === o).length;
    const detail = `${count('commit')} correction(s) intégrée(s) sur ${new Set(active.map((j) => j.c.id)).size}${count('conflit') ? `, ${count('conflit')} en conflit (à refaire)` : ''}${count('rien à faire') ? `, ${count('rien à faire')} défaut(s) écarté(s)` : ''}.${missed.length ? ` En échec : ${missed.join(' ; ')}.` : ''}`;
    if (count('commit')) return finish('commit', detail);
    if (count('quota épuisé')) return finish('quota épuisé', detail);
    return finish(count('rien à faire') || count('conflit') ? 'rien à faire' : 'échec', detail);
  } finally {
    for (const dir of shared) fs.rmSync(dir, { recursive: true, force: true });
    for (const dir of shops) await run(root, ['--atelier', dir], { quiet: true });
  }
}

if (process.argv[1] && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`\nErreur : ${err.message}`);
    process.exitCode = 1;
  });
}
