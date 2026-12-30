#!/usr/bin/env node
// Banc d'essai : lance AIM sur une copie jetable d'un projet aux défauts connus, puis compte ceux qu'il a corrigés.
// Consomme de vrais tokens, mais ne touche à aucun de tes projets.
//
// Usage : npm run banc -- [--projet boutique] [--provider claude] [--model sonnet] [--review codex] [--agents 3]
//                         [--corrections 12] [--consigne fichier.txt] [--garder]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRunner } from '../lib/onboard.mjs';
import { mergeTokenUsage, parseUsageMarkerLine, USAGE_MARKER } from '../lib/token-usage.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESULTS = path.join(ROOT, '.auto-improve', 'banc.jsonl');

/** Exécute les vérifications cachées : { defauts: {nom: corrigé ?}, casses: [ce qui marchait et ne marche plus] }. */
export function judge(caseDir, projectDir) {
  const defauts = {};
  const casses = [];
  for (const f of fs.readdirSync(path.join(caseDir, 'verifs')).filter((n) => n.endsWith('.mjs')).sort()) {
    const name = f.replace(/\.mjs$/, '');
    const ok = spawnSync(process.execPath, [path.join(caseDir, 'verifs', f), projectDir], { timeout: 20_000, windowsHide: true }).status === 0;
    if (!name.startsWith('ok-')) defauts[name] = ok;
    else if (!ok) casses.push(name.slice(3));
  }
  return { defauts, casses };
}

/** Un défaut corrigé vaut un point ; une chose cassée en coûte deux. */
export const scoreOf = ({ defauts, casses }) => Object.values(defauts).filter(Boolean).length - 2 * casses.length;

/** Copie jetable d'un projet du banc, prête pour AIM. */
export function prepare(caseDir) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aim-banc-')));
  fs.cpSync(path.join(caseDir, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.cpSync(path.join(caseDir, 'essais'), path.join(dir, 'test'), { recursive: true });
  fs.copyFileSync(path.join(caseDir, 'PROJET.md'), path.join(dir, 'PROJET.md'));
  const auto = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(auto, { recursive: true });
  const name = path.basename(caseDir);
  fs.writeFileSync(path.join(auto, 'run.mjs'), renderRunner(fs.readFileSync(path.join(ROOT, 'templates', 'run.mjs'), 'utf8'), name));
  fs.copyFileSync(path.join(ROOT, 'templates', 'tasks.json'), path.join(auto, 'tasks.json'));
  fs.writeFileSync(path.join(auto, 'config.json'), JSON.stringify({
    name, stack: 'Node.js 22, modules ES, sans dépendance', contextFile: 'PROJET.md', projectRule: 'Aucune dépendance. Code et textes en français.',
    protected: ['^package\\.json$'], protectedText: 'package.json', checks: [{ label: 'node --check', kind: 'js-lint' }, { label: 'npm test', command: 'npm test' }],
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]} : ${r.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Banc AIM');
  git('config', 'user.email', 'banc@example.invalid');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return dir;
}

export async function runBench({ projet = 'boutique', provider = 'claude', model = '', review = '', agents = 3, corrections = 12, consigne = '', garder = false, log = console.log } = {}) {
  if (!/^[a-z0-9-]+$/.test(projet)) throw new Error('Nom de projet du banc invalide.');
  const caseDir = path.join(ROOT, 'banc', projet);
  if (!fs.existsSync(path.join(caseDir, 'verifs'))) throw new Error(`Projet du banc introuvable : ${projet}.`);
  const dir = prepare(caseDir);
  const engine = ['--provider', provider, ...(model ? ['--model', model] : []), ...(review ? ['--review', review] : [])];
  const usage = {};
  let quota = false;
  const run = (args) => new Promise((resolve) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AIM_')));
    const child = spawn(process.execPath, args, { cwd: dir, env: { ...env, AIM_CONSIGNE: consigne, AIM_MUTATION_SEC: '45' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let text = '';
    const onData = (c) => {
      buf += c;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        text += `${line}\n`;
        if (line.includes(USAGE_MARKER)) mergeTokenUsage(usage, parseUsageMarkerLine(line) ?? []);
        else if (line.includes('__AIM_QUOTA__')) quota = true;
        else if (/Résultat :|^- \[|^Preuve|^Filet|\] Preuve|Gardien : |^Erreur/.test(line)) log(`  ${line}`);
      }
    };
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', onData);
    child.on('error', (err) => resolve(err.message));
    child.on('close', () => resolve(text));
  });
  const started = Date.now();
  try {
    const runner = 'scripts/auto-improve/run.mjs';
    log(`Banc « ${projet} » dans ${dir}`);
    await run([runner, '--cure', 'audit', ...engine]);
    const waves = agents > 1 ? Math.ceil(corrections / agents) : corrections;
    for (let i = 0; i < waves && !quota; i++) {
      const text = await run(agents > 1 ? [path.join(ROOT, 'scripts', 'essaim.mjs'), '--agents', String(agents), ...engine] : [runner, '--cure', 'suivant', ...engine]);
      if (/plus aucun constat ouvert/.test(text)) break;
    }
    if (!quota) await run([runner, '--cure', 'filet', ...engine]);
    if (!quota) await run([runner, '--cure', 'bilan', ...engine]);
    const verdict = judge(caseDir, dir);
    const tokens = Object.values(usage).reduce((n, u) => n + (u.totalTokens || 0), 0);
    let filet = null;
    try { filet = JSON.parse(fs.readFileSync(path.join(dir, '.auto-improve', 'cure.json'), 'utf8')).filet; } catch { /* audit en échec */ }
    const result = {
      date: new Date().toISOString(), projet, provider, model, review, agents, consigne: consigne || null, quota,
      score: scoreOf(verdict), sur: Object.keys(verdict.defauts).length, ...verdict, filet: filet && { avant: filet.avant, apres: filet.apres },
      tokens, minutes: Math.round((Date.now() - started) / 6000) / 10,
    };
    fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
    fs.appendFileSync(RESULTS, `${JSON.stringify(result)}\n`);
    return result;
  } finally {
    if (garder) log(`Copie conservée : ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export function parseArgs(args) {
  const o = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i].replace(/^--/, '');
    if (key === 'garder') o.garder = true;
    else if (['projet', 'provider', 'model', 'review'].includes(key)) o[key] = args[++i];
    else if (['agents', 'corrections', 'essais'].includes(key)) o[key] = Math.max(1, Number(args[++i]) || 1);
    else if (key === 'consigne') o.consigne = fs.readFileSync(args[++i], 'utf8').trim();
    else throw new Error(`Option inconnue : ${args[i]}`);
  }
  return o;
}

export const isMain = (url) => Boolean(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(url));

if (isMain(import.meta.url)) {
  try {
    const r = await runBench(parseArgs(process.argv.slice(2)));
    console.log(`\nDéfauts corrigés : ${Object.values(r.defauts).filter(Boolean).length} sur ${r.sur}`);
    for (const [name, ok] of Object.entries(r.defauts)) console.log(`  ${ok ? '✓' : '✕'} ${name}`);
    console.log(`Cassé en route : ${r.casses.join(', ') || 'rien'}`);
    console.log(`Score ${r.score}, ${r.tokens.toLocaleString('fr-FR')} tokens, ${r.minutes} min${r.quota ? ' (interrompu par le quota : résultat partiel)' : ''}`);
  } catch (err) {
    console.error(`Erreur : ${err.message}`);
    process.exitCode = 1;
  }
}
