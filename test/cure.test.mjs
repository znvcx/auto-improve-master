// Cure, mesure du filet et ateliers de templates/run.mjs, dans un dépôt jetable (voir renfort-outils.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BASE_TEST, FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;

const FINDING = { titre: 'Plafond ignoré', gravite: 'haute', fichier: 'src/calcul.mjs:2', probleme: 'Le plafond n’est pas appliqué.', scenario: 'plafonner(9, 5) donne 9', correction: 'Renvoyer max.' };
const CURE_ENGINE = `
if (prompt.includes("Tu es l'AUDITEUR « bugs »")) json({ constats: [${JSON.stringify(FINDING)}, { ...${JSON.stringify(FINDING)}, titre: 'Fausse alerte', gravite: 'critique' }] });
else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });
else if (prompt.includes('CONTRE-ENQUÊTEUR')) json({ avis: [{ id: 'c1', confirme: true, gravite: 'haute' }, { id: 'c2', confirme: false, raison: 'garde en amont' }] });
else if (prompt.includes('passe inaperçue')) { ${save('test/filet.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { plafonner } from '../src/calcul.mjs';\ntest('égalité et dépassement', () => { assert.equal(plafonner(5, 5), 5); assert.equal(plafonner(4, 5), 4); });\n")}resume('test(calcul): couvre le plafond'); }
else { ${FIX}${save('test/calcul.test.mjs', GOOD_TEST)} }`;

test('Cure : audit contre-vérifié, correction prouvée, puis bilan ; le dépôt reste propre', (t) => {
  const s = repo(t, CURE_ENGINE);
  const audit = s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '20' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /=== Résultat : constats ===\s+1 constat\(s\) à corriger : 1 haute ; 1 écarté/);
  assert.ok(s.data('cure.json').filet.avant.essayes > 0, audit.out);
  assert.equal(s.git('status', '--porcelain'), '');

  const fix = s.run(['--cure', 'suivant']);
  assert.equal(fix.status, 0, fix.out);
  const [c1, c2] = s.data('cure.json').constats;
  assert.deepEqual([c1.etat, c1.preuve, c2.etat], ['corrigé', 'prouvee', 'écarté']);
  assert.match(s.run(['--cure', 'suivant']).out, /plus aucun constat ouvert/);

  const report = s.run(['--cure', 'bilan'], { AIM_MUTATION_SEC: '20' });
  assert.match(report.out, /Défauts corrigés : 1, dont 1 prouvé/);
  assert.match(s.read('.auto-improve/cure-bilan.md'), /Plafond ignoré/);
  assert.equal(s.git('worktree', 'list').trim().split('\n').length, 1, 'aucun atelier oublié');
});

// Le faux moteur joue la personne : il modifie un fichier suivi et en crée un autre pendant que l'IA travaille.
const PERSONNE = `${save('src/calcul.mjs', `${FIXED}// travail en cours\n`)}${save('src/nouveau.mjs', 'export const precieux = 1;\n')}`;

test('Cure : le travail de la personne pendant l’audit est sauvegardé et se remet en place', (t) => {
  // Une seule fois, avec un texte qui n'est pas en UTF-8 : la sauvegarde doit le rendre à l'octet près.
  const s = repo(t, `if (prompt.includes("Tu es l'AUDITEUR « bugs »") && !fs.existsSync('.auto-improve/deja')) {
  fs.writeFileSync('.auto-improve/deja', ''); ${PERSONNE} fs.writeFileSync('src/latin1.txt', Buffer.from('caf\\u00e9\\n', 'latin1'));
}\n${CURE_ENGINE}`);
  const audit = s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '1' });
  assert.equal(audit.status, 0, audit.out);
  assert.equal(s.data('cure.json').constats.length, 2, 'l’audit va au bout');
  assert.equal(s.git('status', '--porcelain'), '');
  assert.ok(!fs.existsSync(path.join(s.dir, '.auto-improve', 'patches')), 'pas un correctif refusé à retenter');

  const backup = audit.out.match(/git apply (\S+)/)?.[1];
  assert.ok(backup, audit.out);
  s.git('apply', backup);
  assert.match(s.read('src/calcul.mjs'), /travail en cours/);
  assert.match(s.read('src/nouveau.mjs'), /precieux/);
  assert.deepEqual(fs.readFileSync(path.join(s.dir, 'src/latin1.txt')), Buffer.from('café\n', 'latin1'));
});

// Rangé à part : l'ajouter aux correctifs refusés purgerait le plus ancien d'entre eux.
const backupsOf = (s) => {
  assert.ok(!fs.existsSync(path.join(s.dir, '.auto-improve', 'patches')), 'pas un correctif refusé');
  const dir = path.join(s.dir, '.auto-improve', 'sauvegardes');
  assert.ok(fs.existsSync(dir), 'travail sauvegardé');
  return fs.readdirSync(dir).map((f) => s.read(`.auto-improve/sauvegardes/${f}`)).join('\n');
};

test('quota épuisé en pleine correction : les fichiers sont conservés avant le retour arrière', (t) => {
  const s = repo(t, `${PERSONNE}process.stderr.write("You've hit your 5-hour limit · resets 10pm (Europe/Zurich)\\n"); process.exitCode = 1;`);
  const r = s.run();
  assert.match(r.out, /=== Résultat : quota épuisé ===/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.match(backupsOf(s), /travail en cours[\s\S]*precieux/);
});

test('quota et sauvegarde impossible : les fichiers restent en place et aucun correctif refusé n’est purgé', (t) => {
  const s = repo(t, `${PERSONNE}process.stderr.write("You've hit your 5-hour limit · resets 10pm (Europe/Zurich)\\n"); process.exitCode = 1;`);
  const ids = Array.from({ length: 20 }, (_, i) => `2000-01-01T00-00-${String(i).padStart(2, '0')}-t1`);
  for (const id of ids) {
    s.write(`.auto-improve/patches/${id}.json`, JSON.stringify({ id, taskId: 't1', title: 'À reprendre', reason: 'échec', output: '' }));
    s.write(`.auto-improve/patches/${id}.patch`, 'diff --git a/correctif.txt b/correctif.txt\nnew file mode 100644\n--- /dev/null\n+++ b/correctif.txt\n@@ -0,0 +1 @@\n+texte\n');
  }
  s.write('.auto-improve/sauvegardes', 'un fichier occupe la place du dossier');
  const r = s.run();
  assert.match(r.out, /=== Résultat : quota épuisé ===/);
  assert.match(r.out, /Sauvegarde impossible/);
  assert.match(s.read('src/calcul.mjs'), /travail en cours/);
  assert.match(s.read('src/nouveau.mjs'), /precieux/);
  const kept = fs.readdirSync(path.join(s.dir, '.auto-improve', 'patches')).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(kept, ids.map((id) => `${id}.json`));
  const reprise = s.run(['--retry', ids[0], '--dry']);
  assert.equal(reprise.status, 0, reprise.out);
  assert.match(reprise.out, /simulation/);
});

test('quota du relecteur : le travail est conservé avant le retour arrière', (t) => {
  const s = repo(t, `if (process.env.FAUX_NOM === 'codex') { console.log(JSON.stringify({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } })); process.exitCode = 1; }
else { ${PERSONNE}resume('refactor(calcul): essai'); }`);
  const r = s.run(['--review', 'codex']);
  assert.match(r.out, /=== Résultat : quota épuisé ===/);
  assert.match(backupsOf(s), /travail en cours[\s\S]*precieux/);
});

test('intégration refusée par les vérifications : les fichiers sont conservés avant le retour arrière', (t) => {
  const s = repo(t, '', { config: { checks: [{ label: 'Contrôle', command: 'node .auto-improve/controle.cjs' }], baseline: false } });
  s.write('.auto-improve/controle.cjs', `const fs = require('node:fs'); ${PERSONNE} process.exit(1);`);
  s.write('.auto-improve/livraison/resultat.json', JSON.stringify({ entry: { id: 'cure-c1', outcome: 'livré', detail: 'essai' }, message: 'fix: essai' }));
  s.write('.auto-improve/livraison/travail.patch', 'diff --git a/livre.txt b/livre.txt\nnew file mode 100644\n--- /dev/null\n+++ b/livre.txt\n@@ -0,0 +1 @@\n+livré\n');
  const r = s.run(['--integrer', '.auto-improve/livraison'], { AIM_BASELINE: '0' });
  assert.match(r.out, /en échec après intégration/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.match(backupsOf(s), /travail en cours[\s\S]*precieux/);
});

test('intégration refusée : le plus ancien des 20 correctifs refusés reste disponible pour une reprise', (t) => {
  const s = repo(t, '', { config: { checks: [{ label: 'Contrôle', command: 'node .auto-improve/controle.cjs' }], baseline: false } });
  const ajout = (f) => `diff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+texte\n`;
  s.write('.auto-improve/controle.cjs', "process.exitCode = require('node:fs').existsSync('livre.txt') ? 1 : 0;");
  const ids = Array.from({ length: 20 }, (_, i) => `2000-01-01T00-00-${String(i).padStart(2, '0')}-t1`);
  for (const id of ids) {
    s.write(`.auto-improve/patches/${id}.json`, JSON.stringify({ id, taskId: 't1', title: 'À reprendre', reason: 'échec', output: '' }));
    s.write(`.auto-improve/patches/${id}.patch`, ajout('correctif.txt'));
  }
  s.write('.auto-improve/livraison/resultat.json', JSON.stringify({ entry: { id: 'cure-c1', outcome: 'livré', detail: 'essai' }, message: 'fix: essai' }));
  s.write('.auto-improve/livraison/travail.patch', ajout('livre.txt'));
  assert.match(s.run(['--integrer', '.auto-improve/livraison']).out, /en échec après intégration/);
  const reprise = s.run(['--retry', ids[0], '--dry']);
  assert.equal(reprise.status, 0, reprise.out);
  assert.match(reprise.out, /simulation/);
});

test('filet : les tests ajoutés doivent attraper au moins un bug injecté, et rien d’autre ne bouge', (t) => {
  const s = repo(t, CURE_ENGINE, { source: FIXED });
  const survivor = { file: 'src/calcul.mjs', index: FIXED.indexOf(' > '), from: ' > ', to: ' < ', line: 2, text: 'if (n > max) return max;' };
  s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [survivor] }, constats: [] }));
  const r = s.run(['--cure', 'filet']);
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /Bugs injectés attrapés en plus : 1 sur 1/);

  const useless = repo(t, `${save('test/filet.test.mjs', BASE_TEST.replace('1, 5), 1', '5, 5), 5'))}resume('test(calcul): inutile');`, { source: FIXED });
  useless.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [{ ...survivor, to: ' >= ' }] }, constats: [] }));
  const r2 = useless.run(['--cure', 'filet'], { AIM_MAX_RETRIES: '0' });
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /n'attrapent aucun des bugs injectés/);
});

test('Cure : un défaut réel laissé sans correction reste au bilan, un doublon disparaît', (t) => {
  const s = repo(t, `if (prompt.includes("Tu es l'AUDITEUR « bugs »")) json({ constats: [${JSON.stringify(FINDING)}, { ...${JSON.stringify(FINDING)}, titre: 'Le même autrement' }] });
else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });
else if (prompt.includes('CONTRE-ENQUÊTEUR')) json({ avis: [{ id: 'c1', confirme: true, gravite: 'haute' }, { id: 'c2', confirme: false, raison: 'Doublon de c1.' }] });
else resume('fix(calcul): rien\\nCorrection impossible : fichier protégé.');`);
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '1' }).status, 0);
  assert.deepEqual(s.data('cure.json').constats.map((c) => c.id), ['c1']);
  s.run(['--cure', 'suivant']);
  const [c1] = s.data('cure.json').constats;
  assert.deepEqual([c1.etat, c1.note], ['non résolu', 'fichier protégé.']);
});

test('filet : un bug listé est retrouvé même si le code a bougé depuis l’audit', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `// une ligne de plus\n\n${FIXED}` });
  s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [{ file: 'src/calcul.mjs', index: FIXED.indexOf(' > '), from: ' > ', to: ' < ', line: 2, text: 'if (n > max) return max;' }] }, constats: [] }));
  const r = s.run(['--cure', 'filet']);
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /attrapés en plus : 1 sur 1/);
  assert.deepEqual(s.data('cure.json').filet.survivants, []);
});

test('atelier : retiré sans toucher aux dépendances du projet', (t) => {
  const s = repo(t, '');
  s.write('node_modules/lib/index.js', 'précieux');
  const dir = s.run(['--atelier', 'ouvrir']).out.match(/^ATELIER (.+)$/m)[1].trim();
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/lib/index.js'), 'utf8'), 'précieux');
  s.run(['--atelier', dir]);
  assert.ok(!fs.existsSync(dir));
  assert.equal(s.read('node_modules/lib/index.js'), 'précieux');
  assert.equal(s.run(['--atelier', s.dir]).status, 1, 'un dossier inconnu n’est jamais effacé');
  assert.ok(fs.existsSync(path.join(s.dir, 'src')));
});

// Six fonctions sans test : des bugs partout, sur des lignes différentes.
const LIGNES = Array.from({ length: 6 }, (_, i) => `export const f${i} = (a, b) => a > b && b > ${i};`).join('\n');

test('Cure : la note vient de bugs jamais montrés à l’IA', (t) => {
  // L'auteur ne couvre que les lignes citées dans sa consigne.
  const s = repo(t, `
if (prompt.includes('passe inaperçue')) {
  const vues = [...new Set([...prompt.matchAll(/src\\/calcul\\.mjs:(\\d+)/g)].map((m) => Number(m[1]) - 1))];
  const cas = vues.map((i) => 'assert.equal(m.f' + i + '(' + (i + 2) + ',' + (i + 1) + '), true); assert.equal(m.f' + i + '(' + (i + 1) + ',' + (i + 1) + '), false); assert.equal(m.f' + i + '(' + (i + 1) + ',' + i + '), false); assert.equal(m.f' + i + '(0,' + (i + 1) + '), false);').join('\\n');
  fs.writeFileSync('test/filet.test.mjs', "import test from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport * as m from '../src/calcul.mjs';\\ntest('lignes vues', () => {\\n" + cas + '\\n});\\n');
  resume('test(calcul): couvre les lignes citées');
} else if (prompt.includes("Tu es l'AUDITEUR")) json({ constats: [] });`, {
    source: `${LIGNES}\n`, tests: "import test from 'node:test';\nimport '../src/calcul.mjs';\ntest('chargement', () => {});\n",
    config: { checks: [{ label: 'Tests', command: 'node --test' }] },
  });
  assert.equal(s.run(['--cure', 'audit']).status, 0);
  const { filet } = s.data('cure.json');
  const temoins = new Set(filet.essais.filter((m) => m.temoin).map((m) => m.line));
  const montres = new Set(filet.essais.filter((m) => !m.temoin).map((m) => m.line));
  assert.deepEqual([temoins.size, montres.size], [3, 3]);
  assert.ok(filet.survivants.length && filet.survivants.every((m) => montres.has(m.line) && !temoins.has(m.line)));
  assert.deepEqual(filet.avant, { essayes: 9, attrapes: 0, aveugle: true });

  const renfort = s.run(['--cure', 'filet']);
  assert.equal(renfort.status, 0, renfort.out);
  const consigne = s.prompts().find((p) => p.includes('passe inaperçue'));
  for (const line of temoins) assert.ok(!consigne.includes(`src/calcul.mjs:${line} `), `ligne ${line} montrée`);

  // Les tests n'attrapent que les bugs montrés : la note ne doit pas monter.
  const report = s.run(['--cure', 'bilan']);
  assert.match(report.out, /attrapés par les tests : 0 % avant, 0 % après \(9 bug\(s\) jamais montrés à l'IA ; code JavaScript seulement\)/);
  assert.deepEqual(s.data('cure.json').filet.apres, { essayes: 9, attrapes: 0, aveugle: true });
});

test('Cure : un petit fichier ne pèse pas autant qu’un gros, et un bilan sans mesure de départ note aussi à l’aveugle', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `${FIXED}${LIGNES}\n` });
  s.write('src/petit.mjs', 'export const g = (a, b) => a > b && b > 1;\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'petit');
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_MAX: '14' }).status, 0);
  const cure = s.data('cure.json');
  const count = (f) => cure.filet.essais.filter((m) => m.file === f).length;
  assert.deepEqual([count('src/calcul.mjs'), count('src/petit.mjs')], [12, 2]);

  s.write('.auto-improve/cure.json', JSON.stringify({ ...cure, filet: {} }));
  assert.match(s.run(['--cure', 'bilan']).out, /non mesuré avant, \d+ % après \(\d+ bug\(s\) jamais montrés/);
});

test('Cure : le nombre de bugs injectés se règle', (t) => {
  const s = repo(t, CURE_ENGINE, { source: `${FIXED}${LIGNES}\n` });
  assert.equal(s.run(['--cure', 'audit'], { AIM_MUTATION_MAX: '4' }).status, 0);
  assert.equal(s.data('cure.json').filet.essais.length, 4);
});

// Un projet dont la suite ne connaît que .NET, avec des tests Node à côté.
const SANS_NODE = { checks: [{ label: 'tests .NET', command: 'echo dotnet test' }] };

test('Cure : des tests que rien ne lance sont signalés et aucun score n’est inventé', (t) => {
  const s = repo(t, CURE_ENGINE, { config: SANS_NODE });
  const audit = s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '20' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /Tests qu'aucune vérification ne lance : test\/calcul\.test\.mjs/);
  assert.equal(s.data('cure.json').filet.avant, null);
  assert.deepEqual(s.data('cure.json').testsNonLances, ['test/calcul.test.mjs']);

  // Le test écrit pour Node sert quand même de preuve, et l'IA sait qu'elle ne doit pas le lancer d'ailleurs.
  const fix = s.run(['--cure', 'suivant']);
  assert.equal(fix.status, 0, fix.out);
  assert.equal(s.data('cure.json').constats[0].preuve, 'prouvee', fix.out);
  assert.ok(s.prompts().some((p) => /Ne les lance jamais depuis une autre suite/.test(p)));

  // Une Cure d'avant cette règle avait enregistré 0 % : le bilan ne le reprend pas.
  const cure = s.data('cure.json');
  const essai = { file: 'src/calcul.mjs', index: 1, from: ' > ', to: ' < ', line: 2, text: 'x', attrape: false };
  s.write('.auto-improve/cure.json', JSON.stringify({ ...cure, filet: { avant: { essayes: 1, attrapes: 0 }, survivants: [essai], essais: [essai] } }));
  assert.match(s.run(['--cure', 'filet']).out, /rien à faire/);
  const report = s.run(['--cure', 'bilan']);
  assert.match(report.out, /attrapés par les tests : non mesuré/);
  assert.match(report.out, /filet : non mesuré/);
  assert.equal(s.data('cure.json').filet.avant, null);
});

test('Cure : « npm test » et une commande inconnue sont réputés lancer les tests', (t) => {
  for (const command of ['npm test', 'make verif']) {
    const s = repo(t, CURE_ENGINE, { config: { checks: [{ label: 'Tests', command }] } });
    assert.doesNotMatch(s.run(['--cure', 'audit'], { AIM_MUTATION_SEC: '1' }).out, /aucune vérification ne lance/);
  }
});

/** Règle de commit du projet : refuse tant que `condition` (shell) n'est pas remplie. */
function hook(s, condition, message) {
  s.write('.git/hooks/commit-msg', `#!/bin/sh\n${condition} && exit 0\ncat >&2 <<'MSG'\n${message}\nMSG\nexit 1\n`);
  fs.chmodSync(path.join(s.dir, '.git/hooks/commit-msg'), 0o755);
}

test('commit refusé par le projet : l’auteur lit la règle et s’y plie, son travail est gardé', (t) => {
  const s = repo(t, `if (prompt.includes('Commit refusé par une règle')) resume('fix(calcul): plafond (réf. 12)'); else { ${FIX} }${save('test/calcul.test.mjs', GOOD_TEST)}`);
  hook(s, 'grep -q "réf\\." "$1"', 'Ajoute une référence « réf. N » au titre.');
  const r = s.run([], { AIM_MAX_RETRIES: '1' });
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%s'), /réf\. 12/);
  assert.match(s.git('show', 'HEAD:src/calcul.mjs'), /return max/);
  assert.equal(s.git('status', '--porcelain'), '');
});

test('commit refusé faute de ligne de nouveautés : elle est ajoutée sans l’option « changelog »', (t) => {
  const s = repo(t, `${FIX}${save('test/calcul.test.mjs', GOOD_TEST)}`);
  s.write('scripts/changelog.mjs', "import fs from 'node:fs';\nfs.appendFileSync('CHANGELOG.md', `- ${process.argv[2]}\\n`);\n");
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'journal');
  hook(s, 'git diff --cached --name-only | grep -qx CHANGELOG.md', 'Ajoute l’entrée : node scripts/changelog.mjs "Résumé"');
  const r = s.run([], { AIM_MAX_RETRIES: '0' });
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('show', 'HEAD:CHANGELOG.md'), /^- /);
  assert.equal(s.git('status', '--porcelain'), '');
});

test('relecture : une réserve garde la correction et devient un défaut à traiter, une seule fois', (t) => {
  const engine = `if (prompt.startsWith('Tu relis')) say(process.env.AVIS); else { ${FIX}${save('test/calcul.test.mjs', GOOD_TEST)} }`;
  const run = (source, env) => {
    const s = repo(t, engine);
    s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [{ id: 'c4', ...FINDING, domaine: 'bugs', etat: 'ouvert', essais: 0, source }] }));
    const r = s.run(['--cure', 'suivant', '--review', 'claude'], { AIM_MAX_RETRIES: '0', AIM_GARDIEN: 'jamais', AVIS: 'VERDICT: RESERVE\nUn plafond négatif reste accepté (src/calcul.mjs:2).', ...env });
    return { s, r, constats: s.data('cure.json').constats };
  };
  const { s, r, constats } = run('audit');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(constats.map((c) => [c.id, c.etat, c.source]), [['c4', 'corrigé', 'audit'], ['c5', 'ouvert', 'réserve']]);
  assert.equal(constats[1].fichier, 'src/calcul.mjs:2');
  assert.match(constats[1].probleme, /plafond négatif/);
  assert.match(s.git('log', '-1', '--format=%B'), /Réserve du relecteur : Un plafond négatif/);
  assert.match(s.prompts().at(-1), /C'est le dernier essai/);

  const mixed = run('audit', { AVIS: 'VERDICT: RESERVE\nLe plafond est bien appliqué (src/calcul.mjs:1).\n\nPROBLÈME : un plafond négatif reste accepté (src/calcul.mjs:2).' });
  assert.equal(mixed.constats[1].probleme, 'un plafond négatif reste accepté (src/calcul.mjs:2).', 'ce qui marche n’est pas un défaut');
  assert.equal(mixed.constats[1].fichier, 'src/calcul.mjs:2');

  assert.equal(run('réserve').constats.length, 1, 'pas de réserve en chaîne');
  const refus = run('audit', { AVIS: 'VERDICT: REJET\nLe plafond perd des données.' });
  assert.equal(refus.constats[0].etat, 'ouvert', 'un rejet reste un rejet');
  const off = run('audit', { AIM_RESERVES: '0' });
  assert.ok(!off.s.prompts().some((p) => /VERDICT: RESERVE/.test(p)));
  assert.equal(off.constats.length, 1);
});

test('tests renforcés : ce qui résiste passe après, puis n’est plus demandé', (t) => {
  const s = repo(t, `${save('test/filet.test.mjs', BASE_TEST.replace('1, 5), 1', '2, 5), 2'))}resume('test(calcul): sans effet');`, { source: `${FIXED}${LIGNES}\n` });
  const bugs = LIGNES.split('\n').flatMap((text, i) => [' > ', ' && '].map((from) => ({ file: 'src/calcul.mjs', index: `${FIXED}${LIGNES}`.indexOf(text) + text.indexOf(from), from, to: from === ' > ' ? ' >= ' : ' || ', line: i + 5, text })));
  const surplus = { ...bugs[0], index: FIXED.indexOf(' > '), line: 2, text: 'if (n > max) return max;' };
  s.write('.auto-improve/cure.json', JSON.stringify({ filet: { survivants: [...bugs, surplus] }, constats: [] }));
  const step = () => s.run(['--cure', 'filet'], { AIM_MAX_RETRIES: '0' });
  step();
  assert.deepEqual(s.data('cure.json').filet.survivants.map((m) => m.tentatives ?? 0), [...bugs.map(() => 1), 0]);
  step();
  assert.match(s.prompts().at(-1), /« if \(n > max\) return max; »/);
  step();
  assert.match(step().out, /rien à faire/);
});

test('mesure du C# : fichiers sensibles écartés, bug refusé par le compilateur non compté, note par langage', (t) => {
  const s = repo(t, CURE_ENGINE, {
    source: `${FIXED}${LIGNES}\n`,
    config: { checks: [{ label: 'Tests', command: 'node --test test/calcul.test.mjs' }, { label: 'Tests .NET', command: 'node faux.cjs dotnet test' }], mutationExclure: ['Exclu'] },
  });
  // Faux « dotnet test » : la ligne 1 ne compile plus une fois changée, la ligne 2 est testée, la 3 ne l'est pas.
  const cs = 'var a = x == y;\nvar b = x > y;\nvar c = x < y;\nvar d = x >= y;\n';
  s.write('faux.cjs', `const l = require('node:fs').readFileSync('src/Calcul.cs', 'utf8').split('\\n'); if (!l[0].includes('==')) { console.log('Calcul.cs(1,9): error CS0019: non'); process.exit(1); } process.exit(l[1].includes(' > ') ? 0 : 1);`);
  s.write('src/Calcul.cs', cs);
  s.write('src/Exclu.cs', cs);
  s.write('src/Ventilo.cs', `[DllImport("x")]\n${cs}`);
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'cs');
  const audit = s.run(['--cure', 'audit']);
  assert.equal(audit.status, 0, audit.out);
  const { essais, avant } = s.data('cure.json').filet;
  const sharp = essais.filter((m) => m.file.endsWith('.cs'));
  assert.deepEqual(sharp.map((m) => [m.file, m.line, m.attrape]).sort(), [['src/Calcul.cs', 2, true], ['src/Calcul.cs', 3, false], ['src/Calcul.cs', 4, false]]);
  assert.ok(avant.parLangage['C#'].essayes >= 1 && avant.parLangage.JavaScript.essayes >= 1, JSON.stringify(avant));
  assert.match(s.run(['--cure', 'bilan']).out, /Par langage : .*C# \d+ % avant, \d+ % après/);
  assert.equal(s.git('worktree', 'list').trim().split('\n').length, 1);
});
