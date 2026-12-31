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

const RUNNER = 'scripts/auto-improve/run.mjs';
const SEVERITIES = ['critique', 'haute', 'moyenne', 'basse'];

/** Constats de la prochaine vague : les plus graves d'abord, jamais deux dans le même fichier. */
export function pickWave(constats, agents) {
  const open = constats.filter((c) => c.etat === 'ouvert')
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
  return wave;
}

/** Un tournoi coûte un moteur de plus par défaut : réservé aux cas critiques ou qui ont déjà échoué. */
export const deservesTournament = (c, engines) => engines.length > 1 && (c?.gravite === 'critique' || c?.essais > 0);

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
export function keepRefused(shop, root) {
  const dir = (base) => path.join(base, '.auto-improve', 'patches');
  let names;
  try { names = fs.readdirSync(dir(shop)); } catch { return 0; }
  fs.mkdirSync(dir(root), { recursive: true });
  for (const name of names) fs.copyFileSync(path.join(dir(shop), name), path.join(dir(root), name));
  return names.filter((n) => n.endsWith('.patch')).length;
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
  const wave = pickWave(cure.constats, agents);
  if (args.includes('--dry')) return console.log(`(simulation : ${wave.length} correction(s) en parallèle)`);
  if (!wave.length) return finish('rien à faire', 'Cure : plus aucun constat ouvert.');

  const tournament = deservesTournament(wave[0], engines);
  const jobs = tournament ? engines.map((p) => ({ c: wave[0], p })) : wave.map((c) => ({ c, p: provider }));
  console.log(tournament
    ? `Tournoi sur « ${wave[0].titre} » : ${engines.join(', ')}.`
    : `Essaim de ${jobs.length} agent(s) : ${wave.map((c) => c.titre).join(' ; ')}.`);

  const shops = [];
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
    await Promise.all(active.map((job, i) => run(job.dir, ['--cible', '.auto-improve/cible.json', ...engineArgs(job.p)], {
      tag: tournament ? job.p : `agent ${i + 1}`,
      env: { AIM_BRANCH: 'HEAD', AIM_BASELINE: '0', AIM_LIVRAISON: job.out, AIM_TOKENS_MAX: share ? String(share) : '', AIM_DIRECT_ISSUE_PROMPT: '' },
    })));
    if (skipped) return console.log('=== Résultat : étape passée ===');

    const read = (job) => { try { return JSON.parse(fs.readFileSync(path.join(job.out, 'resultat.json'), 'utf8')); } catch { return null; } };
    const delivered = active.map((job) => ({ job, result: read(job) })).filter((d) => d.result);
    for (const job of active) {
      if (read(job)?.entry.outcome === 'livré') continue;
      try { keepRefused(job.dir, root); } catch (err) { console.log(`[avertissement] Correctif refusé non conservé : ${err.message}`); }
    }
    const ready = delivered.filter((d) => d.result.entry.outcome === 'livré');
    let order = delivered;
    if (tournament && ready.length > 1) {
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
      const winner = pickWinner(ready);
      console.log(`Solution retenue : ${winner.job.p}.`);
      order = [winner, ...delivered.filter((d) => d !== winner)];
    } else if (tournament) order = [...ready, ...delivered.filter((d) => !ready.includes(d))];

    const outcomes = [];
    for (const [i, d] of order.entries()) {
      const r = await run(root, ['--integrer', d.job.out, ...(tournament && i > 0 ? ['--perdant'] : [])], { tag: 'intégration' });
      outcomes.push(r.text.match(/=== Résultat : (.+) ===/)?.[1] ?? 'échec');
    }
    const count = (o) => outcomes.filter((x) => x === o).length;
    const detail = `${count('commit')} correction(s) intégrée(s) sur ${tournament ? 1 : active.length}${count('conflit') ? `, ${count('conflit')} en conflit (à refaire)` : ''}${count('rien à faire') ? `, ${count('rien à faire')} défaut(s) écarté(s)` : ''}.`;
    if (count('commit')) return finish('commit', detail);
    if (count('quota épuisé')) return finish('quota épuisé', detail);
    return finish(count('rien à faire') || count('conflit') ? 'rien à faire' : 'échec', detail);
  } finally {
    for (const dir of shops) await run(root, ['--atelier', dir], { quiet: true });
  }
}

if (process.argv[1] && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`\nErreur : ${err.message}`);
    process.exitCode = 1;
  });
}
