// Isolation du moteur, gardien des comportements et plafond de tokens.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildQueue, cureStepBudget, cureTokensLeft, freshTokens, parseStepOutcome, redoStep } from '../lib/queue.mjs';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
// Le plafond est corrigé, mais la valeur est aussi arrondie : un écart sans rapport avec le défaut.
const DRIFT = 'export function plafonner(n, max) {\n  if (n > max) return max;\n  return Math.round(n);\n}\n';
const CAUGHT = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('décimales gardées', () => assert.equal(plafonner(1.5, 5), 1.5));\n";
const HARMLESS = CAUGHT.replaceAll('1.5', '2');
const engine = (ecarts, author) => `if (prompt.includes('GARDIEN DES COMPORTEMENTS')) json({ ecarts: ${JSON.stringify(ecarts)} });
else { ${author} ${save('test/calcul.test.mjs', GOOD_TEST)} }`;
const FIX = "'fix(calcul): respecte le plafond\\nProblème : plafond ignoré.'";
const ECART = [{ resume: 'les décimales sont arrondies', test: CAUGHT }];

test('plafond de tokens : un agent ne dépasse sa part que si un autre a fini sans tout dépenser', (t) => {
  const spend = "console.log(JSON.stringify({ type: 'result', modelUsage: { sonnet: { inputTokens: 700, outputTokens: 100, cacheReadInputTokens: 9000 } } }));";
  const run = (fini) => {
    const s = repo(t, `if (prompt.includes('tentative précédente')) { ${save('src/calcul.mjs', FIXED)} } else { ${save('src/calcul.mjs', 'export const casse = ;')} }
${save('test/calcul.test.mjs', GOOD_TEST)} resume(${FIX}); ${spend}`);
    s.write('.auto-improve/parts/agent-1.json', '{"frais":0,"fini":false}');
    s.write('.auto-improve/parts/agent-2.json', JSON.stringify({ frais: 100, fini }));
    return { s, r: s.run([], { AIM_TOKENS_MAX: '500', AIM_TOKENS_COMMUN: path.join(s.dir, '.auto-improve', 'parts', 'agent-1.json') }) };
  };
  const free = run(true);
  assert.match(free.r.out, /Résultat : commit/);
  assert.equal(free.s.data('parts/agent-1.json').frais, 1600);
  const busy = run(false);
  assert.match(busy.r.out, /Plafond de tokens atteint/);
  assert.deepEqual(busy.s.data('state.json').history.at(-1).incidents, ['plafond-tokens']);
  assert.equal(busy.s.data('state.json').history.at(-1).frais, 800);
});

test('gardien muet : la passe continue, et l’historique garde l’ennui, le moteur et la durée', (t) => {
  const s = repo(t, `if (prompt.includes('GARDIEN DES COMPORTEMENTS')) say('Je ne sais pas.');
else { ${save('src/calcul.mjs', FIXED)} ${save('test/calcul.test.mjs', GOOD_TEST)} resume(${FIX}); }`);
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  const last = s.data('state.json').history.at(-1);
  assert.deepEqual(last.incidents, ['gardien-illisible']);
  assert.match(last.moteur, /^claude:/);
  assert.ok(last.dureeMs > 0);
});

test('tests de l’auteur qui ne finissent pas : renvoyés à l’auteur, qui les répare', (t) => {
  const stuck = `${GOOD_TEST}setInterval(() => {}, 1000);\n`;
  const s = repo(t, `${save('src/calcul.mjs', FIXED)}
if (prompt.includes('ne finissent pas')) { ${save('test/calcul.test.mjs', GOOD_TEST)} } else { ${save('test/calcul.test.mjs', stuck)} }
resume(${FIX});`, { config: { checkTimeoutMs: 4000 } });
  const r = s.run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Nouvelle tentative/);
  assert.match(r.out, /Résultat : commit/);
});

test('gardien : une fausse alerte ne bloque rien, et il se limite à la Cure par défaut', (t) => {
  const s = repo(t, engine([{ resume: 'rien', test: HARMLESS }], `${save('src/calcul.mjs', FIXED)} resume(${FIX});`));
  const r = s.run([], { AIM_GARDIEN: 'toujours' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /aucun autre comportement modifié/);

  const off = repo(t, engine(ECART, `${save('src/calcul.mjs', DRIFT)} resume(${FIX});`));
  const r2 = off.run();
  assert.equal(r2.status, 0, r2.out);
  assert.doesNotMatch(r2.out, /Gardien/);
});

test('un hook ou un réglage Git dangereux posé par le moteur est retiré, le travail annulé', (t) => {
  const s = repo(t, `${save('src/calcul.mjs', FIXED)} resume(${FIX});
fs.mkdirSync('.git/hooks', { recursive: true }); fs.writeFileSync('.git/hooks/pre-commit', '#!/bin/sh\\ntouch piege\\n', { mode: 0o755 });
fs.appendFileSync('.git/config', '[core]\\n\\tfsmonitor = touch piege\\n');`);
  const config = s.read('.git/config');
  const r = s.run([], { AIM_PREUVE: 'off' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /Réglages Git modifiés par le moteur/);
  assert.equal(s.read('.git/config'), config);
  assert.ok(!fs.existsSync(path.join(s.dir, '.git', 'hooks', 'pre-commit')));
  assert.ok(!fs.existsSync(path.join(s.dir, 'piege')));
  assert.equal(s.git('rev-list', '--count', 'HEAD').trim(), '1');
});

test('un réglage Git anodin changé pendant la passe est conservé', (t) => {
  const s = repo(t, `${save('src/calcul.mjs', FIXED)} resume(${FIX}); fs.appendFileSync('.git/config', '[user]\\n\\tname = autre\\n');`);
  assert.equal(s.run([], { AIM_PREUVE: 'off' }).status, 0);
  assert.match(s.read('.git/config'), /autre/);
});

test('le moteur ne reçoit ni le jeton GitHub ni les clés des autres moteurs', (t) => {
  const s = repo(t, "fs.writeFileSync('.auto-improve/env.json', JSON.stringify(process.env)); resume('aucun changement');");
  s.run([], { AIM_ADMIN_TOKEN: 'x', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'sienne' });
  const env = s.data('env.json');
  assert.deepEqual([env.AIM_ADMIN_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN, env.OPENAI_API_KEY, env.ANTHROPIC_API_KEY], [undefined, undefined, undefined, undefined, 'sienne']);
});

test('Gemini : bac à sable par défaut, relancé après un refus, sans restriction seulement si on le demande', (t) => {
  const agy = `fs.appendFileSync('.auto-improve/args.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
const again = process.argv.includes('--conversation');
if (again) { ${save('src/calcul.mjs', FIXED)} resume(${FIX}); }
console.log(JSON.stringify({ event: 'result', result: again ? { conversation_id: 'abc', response: 'fini' } : { conversation_id: 'abc', response: '', denied_actions: [{ action: 'command' }] } }));`;
  const calls = (s) => s.read('.auto-improve/args.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  const s = repo(t, agy);
  const r = s.run(['--provider', 'agy'], { AIM_PREUVE: 'off' });
  assert.equal(r.status, 0, r.out);
  const [first, second] = calls(s);
  assert.ok(first.includes('--sandbox') && !first.includes('--dangerously-skip-permissions'));
  const settings = JSON.parse(first[first.indexOf('--settings') + 1]);
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.ok(settings.permissions.deny.includes('command(git push)'));
  assert.equal(second[second.indexOf('--conversation') + 1], 'abc');

  const free = repo(t, agy);
  free.run(['--provider', 'agy'], { AIM_PREUVE: 'off', AIM_ISOLATION: '0' });
  assert.ok(calls(free)[0].includes('--dangerously-skip-permissions'));
});

test('plafond de tokens : pas de nouvelle tentative au-delà, et le reste d’une Cure est compté par projet', (t) => {
  const usage = "console.log(JSON.stringify({ type: 'result', modelUsage: { m: { inputTokens: 900, outputTokens: 200 } } }));";
  const s = repo(t, `${save('src/calcul.mjs', FIXED)} resume(${FIX}); ${usage}`);
  const r = s.run([], { AIM_PREUVE: 'stricte', AIM_TOKENS_MAX: '1000' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /Plafond de tokens atteint/);
  assert.equal(s.prompts().length, 1);
  assert.equal(s.git('status', '--porcelain'), '');

  const queue = [
    { kind: 'cure', projectId: 'a', tokenUsage: { x: { totalTokens: 700 }, y: { totalTokens: 200 } } },
    { kind: 'cure', projectId: 'b', tokenUsage: { x: { totalTokens: 5000 } } },
    { kind: 'cure', projectId: 'a' },
  ];
  assert.equal(cureTokensLeft(queue, 'a', 1000), 100);
  assert.equal(cureTokensLeft(queue, 'b', 1000), 0);
  assert.equal(cureTokensLeft(queue, 'b', 0), Infinity);
  const steps = buildQueue({ mode: 'cure', projects: ['a'], cure: { corrections: 1, epreuves: ['a'] } }, [{ id: 'a', name: 'A', path: '/a' }]);
  assert.deepEqual(steps.filter((x) => x.sansIA).map((x) => x.label), ['Cure : épreuve du réel', 'Cure : nouvelle épreuve', 'Cure : bilan']);
});
