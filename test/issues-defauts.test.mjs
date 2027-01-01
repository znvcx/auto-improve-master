// Tout défaut détecté a son issue : Cure, correction refusée, remarque du relecteur. Le détail des failles reste privé dans un dépôt public.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}${save('test/calcul.test.mjs', GOOD_TEST)}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;
const defaut = (id, titre, extra = {}) => ({ id, titre, domaine: 'bugs', gravite: 'moyenne', fichier: 'src/calcul.mjs:2', probleme: `Détail de ${titre}`, scenario: 'plafonner(9, 5) donne 9', correction: '', etat: 'ouvert', essais: 0, source: 'audit', ...extra });

function project(t, engine, { constats, visibility = 'PUBLIC', issues = [] } = {}) {
  const s = repo(t, engine);
  s.write('.auto-improve/gh.json', JSON.stringify({ visibility, issues }));
  if (constats) s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', filet: {}, constats }));
  const env = { FAUX_GH: path.join(s.dir, '.auto-improve', 'gh.json'), AIM_MUTATION_SEC: '1' };
  return { ...s, go: (args = [], extra = {}) => s.run(args, { ...env, ...extra }), issues: () => s.data('gh.json').issues };
}

test('Cure : chaque défaut de l’audit reçoit une issue, sans doublon ni notification, et l’audit suivant les connaît', (t) => {
  const found = [{ titre: 'Plafond ignoré', gravite: 'basse', fichier: 'src/calcul.mjs:2', probleme: 'Voir @types/node.', scenario: 's', correction: 'c' }];
  const s = project(t, `if (prompt.includes('AUDITEUR « bugs »')) json({ constats: ${JSON.stringify(found)} }); else if (prompt.includes('AUDITEUR')) json({ constats: [] }); else json({ avis: [] });`,
    { issues: [{ number: 1, title: 'Ancienne issue', state: 'OPEN', labels: [] }] });
  const r = s.go(['--cure', 'audit']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.issues().map((i) => i.title), ['Ancienne issue', 'Plafond ignoré']);
  assert.match(s.issues()[1].body, /\*\*Gravité\*\* : basse/);
  assert.doesNotMatch(s.issues()[1].body, /@types/);
  assert.equal(s.data('cure.json').constats[0].issue, 2);
  assert.match(s.prompts().find((p) => p.includes('AUDITEUR')), /Ancienne issue \(issue #1\)/);
  s.go(['--cure', 'bilan']);
  assert.equal(s.issues().length, 2);
  assert.match(s.read('.auto-improve/cure-bilan.md'), /Mineurs, gardés pour plus tard : 1[\s\S]*Plafond ignoré \(src\/calcul\.mjs:2, issue #2\)/);
});

test('Cure : un défaut mineur n’est pas corrigé, un défaut moyen l’est et son commit ferme l’issue', (t) => {
  const s = project(t, FIX, { constats: [defaut('c1', 'Gêne', { gravite: 'basse', issue: 4 }), defaut('c2', 'Plafond ignoré', { issue: 5 })] });
  const r = s.go(['--cure', 'suivant']);
  assert.equal(r.status, 0, r.out);
  assert.match(s.git('log', '-1', '--format=%B'), /^Fixes #5$/m);
  assert.match(s.go(['--cure', 'suivant']).out, /plus aucun constat ouvert/);
  assert.match(s.go(['--cure', 'suivant', '--dry'], { AIM_CURE_GRAVITE: 'basse' }).out, /Gêne/);
});

test('Cure : issue fermée sur GitHub et défaut écarté se répercutent de chaque côté', (t) => {
  const open = (number, extra = {}) => ({ number, title: `i${number}`, state: 'OPEN', labels: [], ...extra });
  const s = project(t, '', {
    constats: [defaut('c1', 'A', { issue: 1 }), defaut('c2', 'B', { issue: 2 }), defaut('c3', 'C', { issue: 3, etat: 'écarté' })],
    issues: [open(1, { state: 'CLOSED', stateReason: 'COMPLETED' }), open(2, { state: 'CLOSED', stateReason: 'NOT_PLANNED' }), open(3)],
  });
  s.go(['--publier-constats']);
  assert.deepEqual(s.data('cure.json').constats.map((c) => c.etat), ['corrigé', 'écarté', 'écarté']);
  assert.equal(s.issues()[2].state, 'CLOSED');
});

test('sécurité : détail privé dans un dépôt public, mais rendu à l’IA qui corrige l’issue', (t) => {
  const faille = [defaut('c1', 'Route admin sans jeton', { domaine: 'sécurité' })];
  const s = project(t, FIX, { constats: faille });
  s.go(['--publier-constats']);
  const [issue] = s.issues();
  assert.match(issue.title, /^Défaut de sécurité à corriger \(réf\. [0-9a-f]{8}\)$/);
  assert.doesNotMatch(JSON.stringify(issue), /Route admin|plafonner|calcul/);
  const r = s.go(['--issues']);
  assert.match(s.prompts().at(-1), /Détail de Route admin sans jeton/, r.out);
  assert.equal(s.data('cure.json').constats[0].etat, 'corrigé');
  assert.match(s.go(['--issues']).out, /Aucune issue/, 'corrigée mais pas encore poussée : pas reprise');

  const prive = project(t, '', { constats: faille, visibility: 'PRIVATE' });
  prive.go(['--publier-constats']);
  assert.equal(prive.issues()[0].title, 'Route admin sans jeton');
  const choisi = project(t, '', { constats: faille });
  choisi.go(['--publier-constats'], { AIM_SECURITE_DISCRETE: '0' });
  assert.equal(choisi.issues()[0].title, 'Route admin sans jeton');
});

test('passe normale : une correction refusée laisse une issue, que le correctif repris ferme', (t) => {
  const bad = `${save('src/calcul.mjs', 'export const casse = ;')}resume('fix(calcul): respecte le plafond\\nProblème : plafond ignoré.');`;
  const s = project(t, `if (fs.existsSync('.auto-improve/ok')) { ${FIX} } else { ${bad} }`);
  s.go([], { AIM_MAX_RETRIES: '0' });
  assert.deepEqual(s.issues().map((i) => i.title), ['respecte le plafond']);
  assert.match(s.issues()[0].body, /Problème : plafond ignoré\.[\s\S]*refusée/);
  s.write('.auto-improve/ok', '1');
  const id = fs.readdirSync(path.join(s.dir, '.auto-improve', 'patches')).find((f) => f.endsWith('.json')).slice(0, -5);
  const r = s.go(['--retry', id]);
  assert.match(s.git('log', '-1', '--format=%B'), /^Fixes #1$/m, r.out);
});

test('passe normale : la remarque du relecteur devient une issue', (t) => {
  const s = project(t, `if (prompt.startsWith('Tu relis')) say('VERDICT: RESERVE\\nPROBLÈME : un plafond négatif reste accepté.'); else { ${FIX} }`);
  const r = s.go(['--review', 'claude']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.issues().map((i) => i.title), ['un plafond négatif reste accepté.']);
  assert.match(s.issues()[0].body, /plafond négatif[\s\S]*pendant : Essai/);
});

test('GitHub en panne : la Cure continue, et les défauts sont publiés à l’étape suivante', (t) => {
  const s = project(t, '', { constats: [defaut('c1', 'Plafond ignoré')] });
  const r = s.go(['--cure', 'bilan'], { FAUX_GH: '' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /non publiés en issues/);
  s.go(['--cure', 'bilan']);
  assert.equal(s.issues().length, 1);
  s.go(['--cure', 'bilan'], { AIM_CURE_ISSUES: '0' });
  assert.equal(s.issues().length, 1);
});
