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

// Six fonctions sans test : des bugs partout, sur des lignes différentes.
const LIGNES = Array.from({ length: 6 }, (_, i) => `export const f${i} = (a, b) => a > b && b > ${i};`).join('\n');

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
  const step = () => s.run(['--cure', 'filet'], { AIM_MAX_RETRIES: '0', AIM_CARTE: '0' });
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
