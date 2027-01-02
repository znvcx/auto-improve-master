import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_MODELS } from '../lib/agy-usage.mjs';
import { CONFIG_SCHEMA } from '../lib/app-config.mjs';
import { engineEnv } from '../lib/exec.mjs';
import { runPrAudit } from '../lib/github.mjs';
import { FALLBACK_GROK_MODELS, getGrokModels, getGrokUsage, grokArgs, parseGrokModels, withPromptFile } from '../lib/grok.mjs';
import { LIMIT_RE, PROVIDER_LABELS, PROVIDERS, quotaView, suggestSwitch } from '../lib/pilot.mjs';
import { buildQueue, parseQuotaMarkerLine, QUOTA_MARKER } from '../lib/queue.mjs';
import { ENV_KEYS } from '../lib/setup.mjs';
import { createStreamJsonPrinter, extractGrokTokenEntries } from '../lib/token-usage.mjs';
import { checkReadable } from '../lib/until.mjs';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const END = {
  type: 'end', stopReason: 'end_turn', sessionId: 's', total_cost_usd: 0.0127,
  usage: { input_tokens: 800, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 300, reasoning_tokens: 100, total_tokens: 5100 },
};

test('grokArgs : lecture seule sans shell ni écriture, écriture sur liste fermée', () => {
  const read = grokArgs('grok-4.7:high', 'c.txt', { platform: 'linux' });
  assert.deepEqual(read.slice(0, 8), ['--prompt-file', 'c.txt', '--output-format', 'streaming-json', '--model', 'grok-4.7', '--effort', 'high']);
  assert.equal(read[read.indexOf('--tools') + 1], 'read_file,grep,list_dir');
  assert.equal(read[read.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(!read.includes('--allow'));

  const write = grokArgs('grok-build', 'c.txt', { allow: ['Edit', 'Bash(npm test:*)'], platform: 'win32' });
  assert.equal(write[write.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.deepEqual(write.filter((_, i) => write[i - 1] === '--allow'), ['Edit', 'Bash(npm test:*)']);
  assert.ok(!write.includes('--sandbox'), 'aucun bac à sable sous Windows');
  assert.ok(!write.includes('--effort'), 'modèle sans effort : réglage de Grok conservé');
});

test('la consigne est effacée après usage, même en cas d’échec', async () => {
  let seen;
  await assert.rejects(withPromptFile('consigne é', async (file) => {
    seen = file;
    assert.equal(fs.readFileSync(file, 'utf8'), 'consigne é');
    throw new Error('panne');
  }), /panne/);
  assert.equal(fs.existsSync(path.dirname(seen)), false);
});

test('modèles : liste lue, doublons retirés, repli si Grok est absent', async () => {
  const models = parseGrokModels('Available models:\n* grok-4.7 (default)\n  grok-4.7\n  grok-code-fast-1\n');
  assert.deepEqual(models.map((m) => m.id), ['grok-4.7:low', 'grok-4.7:medium', 'grok-4.7:high', 'grok-code-fast-1']);
  assert.equal(models[1].label, 'Grok 4.7 (Medium)');
  assert.ok(FALLBACK_GROK_MODELS.some((m) => m.id === DEFAULT_MODELS.grok));
  let calls = 0;
  const run = async () => { calls += 1; return { status: 1, stdout: '' }; };
  assert.equal(await getGrokModels({ force: true, run }), FALLBACK_GROK_MODELS);
  await getGrokModels({ run });
  assert.equal(calls, 1, 'un échec n’est pas retenté à chaque lecture');
});

test('tokens : seul l’événement final compte, réflexion comprise dans la sortie', () => {
  const [entry] = extractGrokTokenEntries(END, 'grok-4.7:medium');
  assert.deepEqual(entry, {
    provider: 'grok', model: 'grok-4.7:medium', inputTokens: 800, outputTokens: 200, thinkingTokens: 100,
    cacheReadTokens: 4000, cacheCreationTokens: 0, totalTokens: 5100, costUsd: 0.0127,
  });
  const out = [];
  const usage = [];
  const printer = createStreamJsonPrinter({ provider: 'grok', model: 'm', onText: (t) => out.push(t), onUsageEntries: (e) => usage.push(...e) });
  for (const e of [{ type: 'thought', data: 'secret' }, { type: 'text', data: 'Bon' }, { type: 'tool_call', toolName: 'grep' }, { type: 'usage', usage: END.usage }, { type: 'error', message: 'panne' }, END]) printer.push(`${JSON.stringify(e)}\n`);
  printer.flush();
  assert.deepEqual(out, ['Bon', '\n[outil] grep\n', '\nErreur : panne\n']);
  assert.equal(usage.length, 1);
});

test('quota inconnu : jamais inventé, et Grok épuisé est remplacé', async () => {
  const grok = await getGrokUsage();
  assert.equal(grok.available, false);
  assert.equal(quotaView(grok, 'grok'), null);
  const full = { available: true, fiveHour: { usedPercent: 100 } };
  const free = { available: true, fiveHour: { usedPercent: 10 } };
  assert.equal(suggestSwitch({ claude: full, grok }, 'claude'), null, 'pas de bascule vers un quota inconnu');
  assert.equal(suggestSwitch({ claude: free, grok: full }, 'grok').to, 'claude');
  assert.match(checkReadable({ type: 'quota', window: '5h' }, [{ provider: 'grok', model: 'm' }], { grok }), /illisible pour Grok/);
  assert.match('You have reached your monthly spending limit', LIMIT_RE);
  assert.equal(parseQuotaMarkerLine(`${QUOTA_MARKER}{"provider":"grok","message":"limite"}`).provider, 'grok');
});

test('file, configuration et clés connaissent Grok', () => {
  const [step] = buildQueue({ projects: ['a'], catalogIterations: 1, provider: 'grok' }, [{ id: 'a', name: 'A', path: '/a' }]);
  assert.deepEqual([step.provider, step.model], ['grok', DEFAULT_MODELS.grok]);
  assert.deepEqual(Object.keys(PROVIDER_LABELS).sort(), [...PROVIDERS].sort());
  const entry = (key) => CONFIG_SCHEMA.find((e) => e.key === key);
  assert.deepEqual(entry('behavior.enabledProviders').default, PROVIDERS);
  for (const p of PROVIDERS) assert.match(p, entry('behavior.enabledProviders').itemPattern);
  for (const key of ['behavior.defaultReviewProvider', 'behavior.failureAnalysisProvider', 'integrations.modelCardAiProvider']) {
    assert.ok(entry(key).options.some((o) => o.value === 'grok'), key);
  }
  assert.equal(ENV_KEYS.XAI_API_KEY.secret, true);
  const env = { XAI_API_KEY: 'x', OPENAI_API_KEY: 'o' };
  assert.deepEqual(engineEnv('grok', env), { XAI_API_KEY: 'x' });
  assert.deepEqual(engineEnv('claude', env), {});
  assert.deepEqual(engineEnv(null, env), {});
});

test('revue des PR : Grok reçoit la consigne par fichier, en lecture seule', async () => {
  let call;
  const run = async (_cmd, args) => ({ status: 0, stdout: args[1] === 'list' ? JSON.stringify([{ number: 3, title: 'Titre', headRefName: 'x', baseRefName: 'main' }]) : 'diff', stderr: '' });
  const spawn = async (cmd, args, _cwd, opts) => {
    call = { cmd, args, opts, prompt: fs.readFileSync(args[args.indexOf('--prompt-file') + 1], 'utf8') };
    return 0;
  };
  const res = await runPrAudit({ name: 'A', path: process.cwd() }, 's', false, { appendLog() {}, setActiveChild() {}, provider: 'grok' }, { run, spawn });
  assert.equal(res.outcome, 'revue');
  assert.match(path.basename(call.cmd), /^grok(\.exe)?$/);
  assert.match(call.prompt, /PR #3: Titre/);
  assert.equal(call.opts.stdinText, undefined);
  assert.ok(call.args.includes('--tools'));
});

test('runner : Grok corrige, le commit porte son nom et ses tokens sont comptés', (t) => {
  const s = repo(t, `fs.appendFileSync('.auto-improve/args.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
fs.writeFileSync('src/calcul.mjs', ${JSON.stringify(FIXED)});
fs.writeFileSync('test/calcul.test.mjs', ${JSON.stringify(GOOD_TEST)});
resume('fix(calcul): respecte le plafond');
console.log(JSON.stringify(${JSON.stringify(END)}));`);
  const r = s.run(['--provider', 'grok']);
  assert.match(s.git('log', '-1', '--format=%B'), /Co-Authored-By: Grok \(grok-4\.7:medium\)/, r.out);
  const args = JSON.parse(s.read('.auto-improve/args.jsonl').trim().split('\n')[0]);
  const allowed = args.filter((_, i) => args[i - 1] === '--allow');
  assert.ok(allowed.includes('Edit') && allowed.includes('Bash(node --test:*)'));
  assert.ok(!allowed.some((a) => a === 'Bash' || /git (commit|push)/.test(a)));
  assert.match(s.prompts()[0], /Seules ces commandes shell/);
  assert.match(r.out, /"provider":"grok".*"totalTokens":5100/);
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'consigne.txt')), false);
});

test('runner : Grok relit sans shell, et son quota épuisé n’est pas un échec', (t) => {
  const s = repo(t, `if (process.env.FAUX_NOM === 'grok') {
  fs.writeFileSync('.auto-improve/relecteur.json', JSON.stringify(process.argv.slice(2)));
  say('VERDICT: OK\\nRien à signaler.');
} else {
  fs.writeFileSync('src/calcul.mjs', ${JSON.stringify(FIXED)});
  fs.writeFileSync('test/calcul.test.mjs', ${JSON.stringify(GOOD_TEST)});
  resume('fix(calcul): respecte le plafond');
}`);
  const r = s.run(['--review', 'grok']);
  assert.match(r.out, /Contre-expertise par Grok/);
  assert.match(s.git('log', '-1', '--format=%s'), /respecte le plafond/, r.out);
  const args = s.data('relecteur.json');
  assert.ok(args.includes('--tools') && !args.includes('--allow'));

  const dry = repo(t, `console.log(JSON.stringify({ type: 'error', message: 'You have reached your monthly spending limit' })); process.exit(1);`);
  const q = dry.run(['--provider', 'grok']);
  assert.equal(parseQuotaMarkerLine(q.out.split('\n').find((l) => l.includes(QUOTA_MARKER)) ?? '')?.provider, 'grok', q.out);
});
