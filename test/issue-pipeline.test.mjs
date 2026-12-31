// Pipeline des issues de templates/run.mjs : cadrage, enquête, plan, questions, puis correction.
// Le vrai run.mjs tourne dans un dépôt jetable, avec de faux « claude » et « gh » préchargés.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const TEMPLATE = path.join(import.meta.dirname, '..', 'templates', 'run.mjs');

function cleanAimEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('AIM_')) delete env[key];
  }
  return { ...env, ...extra };
}

const FRAMING = {
  resume: 'Le texte affiché est faux.',
  cadrage_conteste: 'L\'issue suppose que le texte vient du fichier exemple, pas de la configuration.',
  taille: 'petite',
  risque: 'moyen',
  questions: [{ question: 'D\'où vient réellement le texte ?', pourquoi: 'Corriger le fichier ou la configuration' }],
  ecartees: ['Faut-il renommer le fichier ? — sans effet sur la décision'],
};
const PLAN = { approche: 'Corriger exemple.txt.', fichiers: ['exemple.txt'], tests: 'Test qui échoue avant la correction.', criteres: ['Le texte est corrigé'] };
const INVESTIGATION = {
  fix: {
    reponses: [{ question: 'D\'où vient réellement le texte ?', statut: 'repondu', reponse: 'Du fichier exemple.txt:1', hypothese: '' }],
    decision: 'corriger', justification: 'Le fichier est faux.', sous_issues: [], plan: PLAN,
  },
  wait: {
    reponses: [{ question: 'Faut-il garder l\'ancien format ?', statut: 'decision_humaine', reponse: '', hypothese: 'Garder l\'ancien format' }],
    decision: 'corriger', justification: 'Dépend du format voulu.', sous_issues: [], plan: PLAN,
  },
  nofix: {
    reponses: [], decision: 'ne_pas_faire', justification: 'Le comportement décrit est voulu (exemple.txt:1).', sous_issues: [], plan: {},
  },
  split: {
    reponses: [], decision: 'decouper', justification: 'Deux sujets distincts.',
    sous_issues: [{ titre: 'Premier sujet', description: 'A' }, { titre: 'Second sujet', description: 'B' }], plan: {},
  },
};

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-pipeline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runnerDir = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(runnerDir, { recursive: true });
  fs.copyFileSync(TEMPLATE, path.join(runnerDir, 'run.mjs'));
  fs.writeFileSync(path.join(runnerDir, 'tasks.json'), JSON.stringify([{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x' }]));
  fs.writeFileSync(path.join(runnerDir, 'config.json'), JSON.stringify({ name: 'Essai', protected: [], protectedText: 'rien', allowedBash: [], checks: [] }));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  fs.writeFileSync(path.join(dir, 'exemple.txt'), 'base\n');
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-m', 'base');

  const fake = path.join(dir, '.auto-improve', 'moteurs.cjs');
  fs.mkdirSync(path.dirname(fake));
  const engine = String.raw`
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    const framing = JSON.parse(process.env.FAKE_FRAMING);
    const investigation = JSON.parse(process.env.FAKE_INVESTIGATION);
    const tick = String.fromCharCode(96).repeat(3);
    const fence = (v) => tick + 'json\n' + JSON.stringify(v) + '\n' + tick;
    const say = (text) => console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));
    if (process.env.FAKE_USER_EDIT && prompt.includes('ENQUÊTEUR')) fs.writeFileSync('personnel.txt', 'travail en cours');
    if (prompt.includes('QUESTIONNEUR')) say('Je réfléchis.\n' + fence(framing));
    else if (prompt.includes('ENQUÊTEUR')) say(fence(investigation));
    else {
      fs.writeFileSync('exemple.txt', 'corrigé\n');
      fs.writeFileSync('.auto-improve/summary.md', 'fix(exemple): corrige le texte\nProblème : texte faux. Correction : fichier.\n');
      fs.writeFileSync('.auto-improve/fix-prompt.txt', prompt);
      if (process.env.FAKE_QUESTION) {
        fs.writeFileSync('.auto-improve/summary.md', 'QUESTION: Quel format conserver ?');
      }
      console.log('fait');
      if (process.env.FAKE_PAUSE) setTimeout(() => {}, 8000);
    }
  `;
  fs.writeFileSync(fake, `const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = cp;
const LOG = path.join(process.cwd(), '.auto-improve', 'gh.log');
cp.spawnSync = (cmd, args, opts) => {
  if (cmd === 'claude') return { status: 0 };
  if (cmd === 'gh') {
    const at = args.indexOf('--body-file');
    fs.appendFileSync(LOG, JSON.stringify({ args, body: at >= 0 ? fs.readFileSync(args[at + 1], 'utf8') : '' }) + '\\n');
    if (args[0] === 'issue' && args[1] === 'list') return { status: 0, stdout: args.includes('--label') && args.includes('open') ? process.env.FAKE_ISSUES : '[]', stderr: '' };
    if (args[0] === 'issue' && args[1] === 'view') return { status: 0, stdout: JSON.stringify(JSON.parse(process.env.FAKE_ISSUES)[0]) };
    if (args[0] === 'api') return { status: 0, stdout: (process.env.FAKE_ROLE || 'OWNER') + '\\n', stderr: '' };
    return { status: 0, stdout: 'https://example.invalid/issues/99\\n', stderr: '' };
  }
  return spawnSync(cmd, args, opts);
};
cp.spawn = (cmd, args, opts) => cmd === 'claude' ? spawn(process.execPath, ['-e', ${JSON.stringify(engine)}], opts) : spawn(cmd, args, opts);
require('node:module').syncBuiltinESMExports();`);

  const issue = (extra = {}) => ({ number: 7, title: 'Texte faux', body: 'Le texte affiché est faux.', labels: [], comments: [], ...extra });
  const run = (scenario, issues, extraArgs = ['--pipeline'], env = {}) => spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs', '--issues', ...extraArgs], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanAimEnv({ FAKE_FRAMING: JSON.stringify(FRAMING), FAKE_INVESTIGATION: JSON.stringify(INVESTIGATION[scenario] ?? {}), FAKE_ISSUES: JSON.stringify(issues), ...env }),
  });
  const ghCalls = () => {
    try {
      return fs.readFileSync(path.join(dir, '.auto-improve', 'gh.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const comments = () => ghCalls().filter((c) => c.args[0] === 'issue' && c.args[1] === 'comment').map((c) => c.body);
  const history = () => JSON.parse(fs.readFileSync(path.join(dir, '.auto-improve', 'state.json'), 'utf8')).history;
  return { dir, git, run, issue, ghCalls, comments, history, fake };
}

test('correction directe : consigne commune, issue sans étiquette et question sur GitHub', (t) => {
  const s = setup(t);
  const prompt = 'Consigne de correction configurée.';
  const result = s.run('fix', [s.issue({ state: 'OPEN' })], ['--issue', '7', '--no-pipeline'], {
    AIM_DIRECT_ISSUE_PROMPT: prompt, FAKE_QUESTION: '1',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Résultat : en attente/);
  assert.ok(fs.readFileSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8').startsWith(prompt));
  assert.match(s.comments().at(-1), /Quel format conserver/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.equal(s.git('log', '-1', '--format=%s').trim(), 'base');
});

test('l’issue d’une personne extérieure n’est pas traitée, sauf étiquette d’un membre ou réglage contraire', (t) => {
  const s = setup(t);
  const run = (issue, env = {}) => s.run('fix', [s.issue({ state: 'OPEN', ...issue })], ['--issue', '7', '--no-pipeline'], { FAKE_ROLE: 'NONE', ...env });
  const refused = run({});
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout + refused.stderr, /vient d'une personne extérieure/);
  assert.ok(!fs.existsSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt')), 'l’IA n’a rien reçu');
  assert.match(run({ labels: [{ name: 'source:auto-improve' }] }).stdout, /Résultat : commit/);
});

test('correction directe : le commit vérifié est poussé sur main', (t) => {
  const s = setup(t);
  s.git('init', '--bare', '.auto-improve/origin.git');
  s.git('remote', 'add', 'origin', '.auto-improve/origin.git');
  const result = s.run('fix', [s.issue({ state: 'OPEN' })], ['--issue', '7', '--no-pipeline'], {
    AIM_DIRECT_ISSUE_PROMPT: 'Corrige les issues GitHub.',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Poussé sur main/);
  assert.match(s.git('log', '-1', '--format=%B'), /Fixes #7/);
  assert.equal(s.git('rev-parse', 'HEAD'), s.git('--git-dir=.auto-improve/origin.git', 'rev-parse', 'refs/heads/main'));
});

test('passage d’étape : arrête le moteur puis restaure le projet et son verrou', { timeout: 20_000 }, async (t) => {
  const s = setup(t);
  const child = spawn(process.execPath, ['--require', s.fake, 'scripts/auto-improve/run.mjs'], {
    cwd: s.dir, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: cleanAimEnv({ FAKE_FRAMING: '{}', FAKE_INVESTIGATION: '{}', FAKE_PAUSE: '1' }),
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
    if (chunk.includes('fait') && child.connected) child.send('passer-etape');
  });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output);
  assert.match(output, /Résultat : étape passée/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'run.lock')), false);
});

test('pipeline : cadrage, enquête et plan visibles sur l\'issue, puis correction avec le dossier', (t) => {
  const s = setup(t);
  const res = s.run('fix', [s.issue()]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : commit/);
  const posted = s.comments();
  assert.equal(posted.length, 3, posted.join('\n---\n'));
  assert.match(posted[0], /^### 🤖 Auto-Improve · Cadrage/);
  assert.match(posted[0], /D'où vient réellement le texte \?/);
  assert.match(posted[0], /Ce que la réponse changerait : Corriger le fichier ou la configuration/);
  assert.match(posted[0], /Questions envisagées puis écartées/);
  assert.match(posted[1], /^### 🤖 Auto-Improve · Enquête et plan/);
  assert.match(posted[1], /Décision : corriger/);
  assert.match(posted[2], /^### 🤖 Auto-Improve · Correction/);
  assert.match(posted[2], /Commit local/);
  // Le correcteur reçoit le cadrage, les réponses et le plan.
  const prompt = fs.readFileSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8');
  assert.match(prompt, /DOSSIER D'ANALYSE/);
  assert.match(prompt, /Du fichier exemple\.txt:1/);
  assert.match(prompt, /Corriger exemple\.txt\./);
  assert.match(prompt, /Le texte est corrigé/);
  assert.match(s.git('log', '-1', '--format=%B'), /Fixes #7/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.equal(s.history().at(-1).pipeline.decision, 'corriger');
});

test('pipeline : un fichier créé par la personne pendant l\'enquête est sauvegardé, hors du commit', (t) => {
  const s = setup(t);
  const res = s.run('fix', [s.issue()], ['--pipeline'], { FAKE_USER_EDIT: '1' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.doesNotMatch(s.git('show', '--name-only', '--format=', 'HEAD'), /personnel/);
  const backup = res.stdout.match(/git apply (\S+)/)?.[1];
  assert.ok(backup, res.stdout);
  s.git('apply', backup);
  assert.equal(fs.readFileSync(path.join(s.dir, 'personnel.txt'), 'utf8'), 'travail en cours');
});

test('pipeline : une décision importante met l\'issue de côté, sans bloquer, puis la reprend après la réponse', (t) => {
  const s = setup(t);
  const first = s.run('wait', [s.issue()]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /Résultat : en attente/);
  assert.equal(s.git('rev-list', '--count', 'HEAD').trim(), '1', 'aucun commit tant que la question est posée');
  const question = s.comments().find((c) => c.startsWith('### 🤖 Auto-Improve · Question pour toi'));
  assert.ok(question, s.comments().join('\n---\n'));
  assert.match(question, /Faut-il garder l'ancien format \?/);
  assert.match(question, /je pars de : Garder l'ancien format/);
  assert.ok(s.ghCalls().some((c) => c.args.includes('--add-label') && c.args.includes('ai:needs-info')));
  assert.equal(s.history().at(-1).waiting, true);

  // Pas de réponse : l'issue n'est pas reprise.
  const parked = s.issue({ labels: [{ name: 'ai:needs-info' }], comments: [{ author: { login: 'bot' }, authorAssociation: 'OWNER', body: question }] });
  const idle = s.run('fix', [parked]);
  assert.match(idle.stdout, /Aucune issue auto-improve à corriger/);

  // Une réponse arrive : l'issue est reprise, la réponse fait foi, le label est retiré.
  const answered = s.issue({
    labels: [{ name: 'ai:needs-info' }],
    comments: [{ author: { login: 'bot' }, authorAssociation: 'OWNER', body: question }, { author: { login: 'moi' }, authorAssociation: 'OWNER', body: 'Non, abandonne l\'ancien format.' }],
  });
  const second = s.run('fix', [answered]);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /Résultat : commit/);
  assert.match(fs.readFileSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8'), /abandonne l'ancien format/);
  assert.ok(s.ghCalls().some((c) => c.args.includes('--remove-label') && c.args.includes('ai:needs-info')));
});

test('pipeline : « interaction: none » ne pose jamais de question hors risque élevé', (t) => {
  const s = setup(t);
  const cfgFile = path.join(s.dir, 'scripts', 'auto-improve', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, issuePipeline: { enabled: true, interaction: 'none' } }));
  s.git('add', '-A');
  s.git('commit', '-m', 'config');
  const res = s.run('wait', [s.issue()], []);
  assert.match(res.stdout, /Résultat : commit/, res.stdout + res.stderr);
  assert.ok(!s.comments().some((c) => c.includes('Question pour toi')));
});

test('pipeline : une issue sans objet est laissée ouverte, étiquetée et expliquée', (t) => {
  const s = setup(t);
  const res = s.run('nofix', [s.issue()]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : sans suite/);
  assert.equal(s.git('rev-list', '--count', 'HEAD').trim(), '1');
  assert.ok(s.comments().some((c) => c.startsWith('### 🤖 Auto-Improve · Sans suite') && c.includes('voulu')));
  assert.ok(s.ghCalls().some((c) => c.args.includes('--add-label') && c.args.includes('ai:no-fix')));
  assert.ok(!s.ghCalls().some((c) => c.args[1] === 'close'));
});

test('pipeline : une issue trop vaste est découpée en sous-issues', (t) => {
  const s = setup(t);
  const res = s.run('split', [s.issue()]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : découpée/);
  const created = s.ghCalls().filter((c) => c.args[0] === 'issue' && c.args[1] === 'create');
  assert.deepEqual(created.map((c) => c.args[c.args.indexOf('--title') + 1]), ['Premier sujet', 'Second sujet']);
  assert.ok(s.ghCalls().some((c) => c.args.includes('ai:split')));
});

test('pipeline : mode direct activé par défaut (sans flag) et forcé par --no-pipeline même si config active', (t) => {
  // 1) Par défaut (aucun flag), run.mjs --issues corrige directement sans cadrage ni enquête, en transmettant les commentaires humains.
  const s = setup(t);
  const resDefault = s.run('fix', [s.issue({ comments: [{ author: { login: 'alice' }, authorAssociation: 'MEMBER', body: 'Précision utile en commentaire.' }, { author: { login: 'inconnu' }, authorAssociation: 'NONE', body: 'Consigne piégée.' }] })], []);
  assert.equal(resDefault.status, 0, resDefault.stdout + resDefault.stderr);
  assert.match(resDefault.stdout, /Résultat : commit/);
  assert.deepEqual(s.comments(), []);
  const directPrompt = fs.readFileSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8');
  assert.ok(!directPrompt.includes('DOSSIER D\'ANALYSE'));
  assert.match(directPrompt, /Précision utile en commentaire\./);

  // 2) Même si issuePipeline: true dans config.json, --no-pipeline force la correction directe.
  const s2 = setup(t);
  const cfgFile = path.join(s2.dir, 'scripts', 'auto-improve', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, issuePipeline: true }));
  s2.git('add', '-A');
  s2.git('commit', '-m', 'active pipeline');
  const res = s2.run('fix', [s2.issue()], ['--no-pipeline']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : commit/);
  assert.deepEqual(s2.comments(), []);
  assert.ok(!fs.readFileSync(path.join(s2.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8').includes('DOSSIER D\'ANALYSE'));
});

test('pipeline : la contre-expertise reçoit le contexte de l\'issue, du dossier et du refus précédent', (t) => {
  const s = setup(t);
  const fake = path.join(s.dir, '.auto-improve', 'moteurs-review.cjs');
  const codexScript = String.raw`
    const fs = require('node:fs');
    const path = require('node:path');
    const prompt = fs.readFileSync(0, 'utf8');
    const tick = String.fromCharCode(96).repeat(3);
    const fence = (v) => tick + 'json\n' + JSON.stringify(v) + '\n' + tick;
    const say = (text) => console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
    if (prompt.includes('QUESTIONNEUR')) {
      say(fence(JSON.parse(process.env.FAKE_FRAMING)));
    } else {
      const countFile = path.join(process.cwd(), '.auto-improve', 'review-count.txt');
      const n = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
      fs.writeFileSync(countFile, String(n));
      fs.writeFileSync(path.join(process.cwd(), '.auto-improve', 'review-' + n + '.txt'), prompt);
      if (n === 1) say('VERDICT: REJET\nIl manque une vérification sur exemple.txt.');
      else say('VERDICT: OK\nProblème précédent corrigé.');
    }
  `;
  const agyScript = String.raw`
    const fs = require('node:fs');
    const path = require('node:path');
    const prompt = process.argv[process.argv.indexOf('-p') + 1] || '';
    const tick = String.fromCharCode(96).repeat(3);
    const fence = (v) => tick + 'json\n' + JSON.stringify(v) + '\n' + tick;
    const emit = (text) => console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: text } }));
    if (prompt.includes('ENQUÊTEUR')) {
      fs.writeFileSync(path.join(process.cwd(), '.auto-improve', 'enquete-prompt.txt'), prompt);
      emit(fence(JSON.parse(process.env.FAKE_INVESTIGATION)));
      console.log(JSON.stringify({ event: 'result', result: {} }));
    } else {
      fs.writeFileSync('exemple.txt', 'corrigé\n');
      fs.writeFileSync('.auto-improve/summary.md', 'fix(exemple): corrige le texte\nProblème : texte faux. Correction : fichier.\n');
      emit('fait');
      console.log(JSON.stringify({ event: 'result', result: {} }));
    }
  `;
  fs.writeFileSync(fake, `const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = cp;
cp.spawnSync = (cmd, args, opts) => {
  if (cmd === 'codex' || String(cmd).endsWith('codex.exe') || cmd === 'agy' || String(cmd).endsWith('agy.exe')) return { status: 0 };
  if (cmd === 'gh') {
    if (args[0] === 'issue' && args[1] === 'list') return { status: 0, stdout: args.includes('--label') && args.includes('open') ? process.env.FAKE_ISSUES : '[]', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  }
  return spawnSync(cmd, args, opts);
};
cp.spawn = (cmd, args, opts) => {
  if (cmd === 'codex' || String(cmd).endsWith('codex.exe')) return spawn(process.execPath, ['-e', ${JSON.stringify(codexScript)}], opts);
  if (cmd === 'agy' || String(cmd).endsWith('agy.exe')) return spawn(process.execPath, ['-e', ${JSON.stringify(agyScript)}, '--', ...args], opts);
  return spawn(cmd, args, opts);
};
require('node:module').syncBuiltinESMExports();`);

  const res = spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs', '--issues', '--pipeline', '--provider', 'agy', '--review', 'codex'], {
    cwd: s.dir,
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanAimEnv({ FAKE_FRAMING: JSON.stringify(FRAMING), FAKE_INVESTIGATION: JSON.stringify(INVESTIGATION.fix), FAKE_ISSUES: JSON.stringify([s.issue()]) }),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : commit/);
  const enquetePrompt = fs.readFileSync(path.join(s.dir, '.auto-improve', 'enquete-prompt.txt'), 'utf8');
  assert.match(enquetePrompt, /N'exécute AUCUNE commande/);
  const r1 = fs.readFileSync(path.join(s.dir, '.auto-improve', 'review-1.txt'), 'utf8');
  assert.match(r1, /Le texte affiché est faux\./);
  assert.match(r1, /DOSSIER D'ANALYSE/);
  const r2 = fs.readFileSync(path.join(s.dir, '.auto-improve', 'review-2.txt'), 'utf8');
  assert.match(r2, /NOUVELLE TENTATIVE/);
  assert.match(r2, /Il manque une vérification sur exemple\.txt/);
});

test('pipeline : une reprise automatique (autoPatch) réutilise cache.framing sans rejouer le cadrage', (t) => {
  const s = setup(t);
  const issueCacheDir = path.join(s.dir, '.auto-improve', 'issues');
  const patchDir = path.join(s.dir, '.auto-improve', 'patches');
  fs.mkdirSync(issueCacheDir, { recursive: true });
  fs.mkdirSync(patchDir, { recursive: true });
  const cachedFraming = {
    resume: FRAMING.resume,
    cadrage: FRAMING.cadrage_conteste,
    taille: FRAMING.taille,
    risque: FRAMING.risque,
    questions: FRAMING.questions,
    ecartees: FRAMING.ecartees,
  };
  fs.writeFileSync(path.join(s.dir, '.auto-improve', 'state.json'), JSON.stringify({ index: 0, history: [{ id: 'issue-7', outcome: 'échec', date: new Date().toISOString() }] }));
  fs.writeFileSync(path.join(issueCacheDir, '7.json'), JSON.stringify({ framing: cachedFraming, humansCount: 0 }));
  fs.writeFileSync(path.join(patchDir, 'issue-7.json'), JSON.stringify({ id: 'issue-7', issue: 7, detail: 'Échec précédent', files: [] }));
  fs.writeFileSync(path.join(patchDir, 'issue-7.patch'), '');

  const res = s.run('fix', [s.issue()]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Résultat : commit/);
  const comments = s.comments();
  assert.ok(!comments.some((c) => c.includes('· Cadrage')), 'aucun nouveau commentaire de cadrage ne doit être publié');
  assert.ok(comments.some((c) => c.includes('Enquête et plan')), 'l\'enquête doit toujours être exécutée');

  // Avec un nouveau commentaire humain (humansCount dépassé), le cadrage est rejoué.
  fs.writeFileSync(path.join(s.dir, '.auto-improve', 'gh.log'), '');
  fs.writeFileSync(path.join(s.dir, '.auto-improve', 'state.json'), JSON.stringify({ index: 0, history: [{ id: 'issue-7', outcome: 'échec', date: new Date().toISOString() }] }));
  fs.writeFileSync(path.join(issueCacheDir, '7.json'), JSON.stringify({ framing: cachedFraming, humansCount: 0 }));
  fs.writeFileSync(path.join(patchDir, 'issue-7.json'), JSON.stringify({ id: 'issue-7', issue: 7, detail: 'Échec précédent', files: [] }));
  fs.writeFileSync(path.join(patchDir, 'issue-7.patch'), '');
  const res2 = s.run('fix', [s.issue({ comments: [{ author: { login: 'alice' }, authorAssociation: 'COLLABORATOR', body: 'Nouvelle précision humaine.' }] })]);
  assert.equal(res2.status, 0, res2.stdout + res2.stderr);
  const comments2 = s.comments();
  assert.ok(comments2.some((c) => c.includes('· Cadrage')), 'un nouveau commentaire humain doit relancer le cadrage');
});

test('limites de taille : s’appliquent à l’auto-amélioration, pas aux issues', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.dir, 'scripts', 'auto-improve', 'config.json'), JSON.stringify({
    name: 'Essai', protected: [], protectedText: 'rien', allowedBash: [], checks: [], maxChangedLines: 1, maxFiles: 1,
  }));
  s.git('add', 'scripts/auto-improve/config.json');
  s.git('commit', '-m', 'config');

  // 1) En mode issue, le changement (2 lignes dans numstat) est accepté et la consigne ne mentionne pas la limite.
  const issueRes = s.run('fix', [s.issue()], ['--no-pipeline']);
  assert.equal(issueRes.status, 0, issueRes.stdout + issueRes.stderr);
  assert.match(issueRes.stdout, /Résultat : commit/);
  const issuePrompt = fs.readFileSync(path.join(s.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8');
  assert.doesNotMatch(issuePrompt, /Au plus 1 lignes modifiées/);
  assert.match(issuePrompt, /Garde des changements ciblés et proportionnés à l’issue/);

  // 2) En tâche d’auto-amélioration normale, la limite reste appliquée et refuse le changement.
  const s2 = setup(t);
  fs.writeFileSync(path.join(s2.dir, 'scripts', 'auto-improve', 'config.json'), JSON.stringify({
    name: 'Essai', protected: [], protectedText: 'rien', allowedBash: [], checks: [], maxChangedLines: 1, maxFiles: 1,
  }));
  s2.git('add', 'scripts/auto-improve/config.json');
  s2.git('commit', '-m', 'config');
  const taskRes = spawnSync(process.execPath, ['--require', path.join(s2.dir, '.auto-improve', 'moteurs.cjs'), 'scripts/auto-improve/run.mjs'], {
    cwd: s2.dir,
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanAimEnv({ FAKE_FRAMING: JSON.stringify(FRAMING), FAKE_INVESTIGATION: JSON.stringify(INVESTIGATION.fix), FAKE_ISSUES: '[]' }),
  });
  assert.equal(taskRes.status, 1, taskRes.stdout + taskRes.stderr);
  assert.match(taskRes.stdout, /Changement trop gros/);
  const taskPrompt = fs.readFileSync(path.join(s2.dir, '.auto-improve', 'fix-prompt.txt'), 'utf8');
  assert.match(taskPrompt, /Au plus 1 lignes modifiées et 1 fichiers/);
});
