// Travail coupé par le quota, et tests lancés seuls : ce qu'une passe a déjà payé ne doit pas être refait ni perdu.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const QUOTA = 'process.stderr.write("You\'ve hit your 5-hour limit · resets 2:40am (Europe/Zurich)\\n"); process.exitCode = 1;';
const FIX = `${save('src/calcul.mjs', FIXED)}${save('test/calcul.test.mjs', GOOD_TEST)}resume('fix(calcul): respecte le plafond');`;
const TWO = [{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x' }, { id: 't2', area: 'bugs', title: 'Suivant', focus: 'y' }];
const markers = (s) => fs.readdirSync(path.join(s.dir, '.auto-improve/sauvegardes')).filter((f) => f.endsWith('.json'));

/** L'auteur corrige, est refusé, puis le quota le coupe pendant la réparation. La passe suivante trouve `suite`. */
const cutDuringRepair = (suite) => `if (prompt.startsWith('Tu relis')) say(fs.existsSync('.auto-improve/coupe') ? 'VERDICT: OK' : 'VERDICT: REJET\\nLe plafond nul plante.');
else if (fs.existsSync('.auto-improve/coupe')) { ${suite} }
else if (prompt.includes('tentative précédente')) { fs.appendFileSync('src/calcul.mjs', '// réparation commencée\\n'); fs.writeFileSync('.auto-improve/coupe', ''); ${QUOTA} }
else { ${FIX} }`;

test('coupé par le quota en pleine réparation : la passe suivante termine ce travail', (t) => {
  const s = repo(t, cutDuringRepair("resume('fix(calcul): respecte le plafond');"), { tasks: TWO });
  assert.match(s.run(['--review', 'claude']).out, /=== Résultat : quota épuisé ===/);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.equal(markers(s).length, 1);

  const r = s.run(['--review', 'claude']);
  assert.match(r.out, /travail coupé par le quota est remis en place[\s\S]*=== Résultat : commit ===/, r.out);
  assert.match(s.read('src/calcul.mjs'), /réparation commencée/);
  const author = s.prompts().filter((p) => p.includes('REPRISE :'));
  assert.equal(author.length, 1);
  assert.match(author[0], /DÉJÀ présentes[\s\S]*Le plafond nul plante/, 'le refus à corriger est rappelé');
  assert.deepEqual(markers(s), [], 'repris une seule fois');
  assert.doesNotMatch(s.run(['--review', 'claude']).out, /remis en place/, 'un autre sous-agent ne le reprend pas');
});

test('coupé deux fois : le travail le plus récent est gardé, et le réglage permet de s’en passer', (t) => {
  const s = repo(t, cutDuringRepair(`fs.appendFileSync('src/calcul.mjs', '// deuxième coupure\\n'); ${QUOTA}`));
  s.run(['--review', 'claude']);
  const [first] = markers(s);
  s.run(['--review', 'claude']);
  const [second, ...others] = markers(s);
  assert.deepEqual(others, []);
  assert.notEqual(second, first);
  assert.match(s.read(`.auto-improve/sauvegardes/${second.replace(/\.json$/, '')}`), /réparation commencée[\s\S]*deuxième coupure/);
  assert.doesNotMatch(s.run(['--review', 'claude'], { AIM_REPRISE: '0' }).out, /remis en place/);
});

const AUDIT = [{ id: 'a1', area: 'audit', title: 'Audit', focus: 'x', scope: 'report' }, TWO[1]];
const FOUND = "fs.writeFileSync('.auto-improve/constats-a-publier.md', '## Bouton muet\\n\\nIl ne fait rien.\\n');";

test('audit coupé une fois ses constats et son résumé écrits : il compte comme terminé', (t) => {
  const s = repo(t, `${FOUND} resume('aucun changement'); ${QUOTA}`, { tasks: AUDIT });
  const r = s.run();
  assert.match(r.out, /=== Résultat : constats ===/, r.out);
  assert.match(r.out, /__AIM_QUOTA__/, 'le serveur met quand même ce moteur de côté');
  const { history, next } = s.data('state.json');
  assert.equal(next, 1);
  assert.deepEqual([history[0].outcome, history[0].quota, history[0].interrupted], ['constats', undefined, false]);
});

test('audit coupé avant son résumé : il sera refait', (t) => {
  const s = repo(t, `${FOUND} ${QUOTA}`, { tasks: AUDIT });
  assert.match(s.run().out, /=== Résultat : quota épuisé ===/);
  assert.equal(s.data('state.json').next ?? 0, 0);
});

test('tests lancés avec « --import fichier » : la preuve par le test fonctionne', (t) => {
  const command = 'node --test --import ./test/prepare.mjs --disable-warning=ExperimentalWarning "test/*.test.mjs"';
  const s = repo(t, FIX, { config: { checks: [{ label: 'Tests', command }] }, tests: GOOD_TEST.split("test('au-dessus'")[0] });
  s.write('test/prepare.mjs', 'globalThis.pret = true;\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'préparation');
  const r = s.run();
  assert.match(r.out, /Preuve : le test échoue sans la correction et passe avec elle/, r.out);
  assert.match(s.prompts()[0], /node --test --test-timeout=30000 --test-force-exit --import \.\/test\/prepare\.mjs \S+ fichier/);
});

test('tests qui échouent lancés seuls malgré la correction : c’est dit, et noté pour le bilan', (t) => {
  const s = repo(t, FIX, { config: { checks: [{ label: 'Tests', command: 'node --test test/calcul.test.mjs' }], testCible: 'node --option-inconnue {fichiers}' } });
  const r = s.run();
  assert.match(r.out, /échouent quand ils sont lancés seuls, même avec la correction/, r.out);
  assert.deepEqual(s.data('state.json').history[0].incidents, ['tests-seuls-en-echec']);
});

test('Pester : seuls les fichiers modifiés sont lancés pour la preuve', (t) => {
  const s = repo(t, `fs.mkdirSync('tests', { recursive: true }); ${save('src/outil.ps1', '# corrigé\n')}${save('tests/Outil.Tests.ps1', '# nouveau test\n')}resume('fix(outil): corrige');`, {
    config: { checks: [{ label: 'Pester', command: 'node outils/pester.cjs "$r = Invoke-Pester tests -PassThru; exit 1"' }] },
  });
  s.write('outils/pester.cjs', "const fs = require('node:fs'); fs.appendFileSync('.auto-improve/pester.txt', process.argv[2] + '\\n'); process.exitCode = fs.readFileSync('src/outil.ps1', 'utf8').includes('corrigé') || !fs.existsSync('tests/Outil.Tests.ps1') ? 0 : 1;");
  s.write('src/outil.ps1', '# ancien\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'outil');
  const r = s.run();
  assert.match(r.out, /Preuve : le test échoue sans la correction et passe avec elle/, r.out);
  assert.match(s.read('.auto-improve/pester.txt'), /Invoke-Pester @\('tests\/Outil\.Tests\.ps1'\) -PassThru/);
});

test('remarque du relecteur : son premier caractère n’est pas mangé', (t) => {
  const s = repo(t, `if (prompt.startsWith('Tu relis')) say(prompt.includes('Objectif annoncé : Retouche') ? 'VERDICT: OK' : 'VERDICT: RESERVE\\nPROBLÈME : Échap ferme tout.'); else { ${FIX} }`);
  const r = s.run(['--review', 'claude']);
  assert.match(r.out, /Retouche : Échap ferme tout/, r.out);
});
