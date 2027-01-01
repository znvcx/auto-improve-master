// Une remarque mineure du relecteur est corrigée juste après le commit ; sinon elle devient une issue.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const save = (file, content) => `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`;
const FIX = `${save('src/calcul.mjs', FIXED)}${save('test/calcul.test.mjs', GOOD_TEST)}resume('fix(calcul): respecte le plafond');`;
const TOUCHED = `${FIXED}// plafond négatif refusé\n`;
const TOUCH = `${save('src/calcul.mjs', TOUCHED)}resume('refactor(calcul): plafond négatif');`;
const RESERVE = "'VERDICT: RESERVE\\nPROBLÈME : un plafond négatif reste accepté.'";

/** `touch` : ce que fait l'auteur pendant la retouche ; `verdict` : avis du relecteur sur elle. */
function play(t, { touch = TOUCH, verdict = "'VERDICT: OK'", env = {} } = {}) {
  const s = repo(t, `if (prompt.startsWith('Tu relis')) say(prompt.includes('Objectif annoncé : Retouche') ? ${verdict} : ${RESERVE});
else if (prompt.includes('Retouche :')) { fs.writeFileSync('.auto-improve/en-attente', fs.readFileSync('.auto-improve/constats-a-publier.md')); ${touch} } else { ${FIX} }`);
  const origin = path.join(s.dir, '.auto-improve', 'origine.git');
  s.git('init', '-q', '--bare', origin);
  s.git('remote', 'add', 'origin', origin);
  const issue = { number: 1, title: 'Plafond ignoré', body: 'x', state: 'OPEN', labels: [], comments: [], author: { login: 'x' }, authorAssociation: 'OWNER' };
  s.write('.auto-improve/gh.json', JSON.stringify({ visibility: 'PRIVATE', issues: [issue] }));
  const r = s.run(['--issue', '1', '--review', 'claude'], {
    AIM_MAX_RETRIES: '0', AIM_ISSUES_CONFIANCE: '0', AIM_DIRECT_ISSUE_PROMPT: 'Corrige.', FAUX_GH: path.join(s.dir, '.auto-improve', 'gh.json'), ...env,
  });
  return {
    ...s, out: r.out, status: r.status,
    subjects: s.git('log', '--format=%s').trim().split('\n'),
    pushed: () => s.git('--git-dir', origin, 'log', '--format=%s', 'main').trim().split('\n'),
    created: s.data('gh.json').issues.slice(1).map((i) => i.title),
    last: s.data('state.json').history.at(-1),
  };
}

test('retouche réussie : second commit poussé, aucune issue, un seul passage dans l’historique', (t) => {
  const s = play(t);
  assert.equal(s.status, 0, s.out);
  assert.deepEqual(s.subjects, ['refactor(calcul): plafond négatif', 'fix(calcul): respecte le plafond', 'base']);
  assert.deepEqual(s.pushed(), s.subjects);
  assert.deepEqual(s.created, []);
  // La remarque était déjà sur le disque pendant la retouche, et seul le premier commit ferme l'issue.
  assert.match(s.read('.auto-improve/en-attente'), /plafond négatif reste accepté/);
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'constats-a-publier.md')), false);
  assert.doesNotMatch(s.git('log', '-1', '--format=%B'), /Fixes #/);
  assert.match(s.git('log', '-1', '--skip=1', '--format=%B'), /Fixes #1/);
  assert.equal(s.last.retouche, 'faite');
  assert.match(s.last.detail, /respecte le plafond[\s\S]*Remarque du relecteur corrigée aussi/);
  assert.equal(s.data('state.json').history.length, 1);
  assert.equal(fs.existsSync(path.join(s.dir, '.auto-improve', 'run.lock')), false);
});

test('retouche ratée : la correction reste, la remarque devient une issue', (t) => {
  const cases = [
    { verdict: "'VERDICT: REJET\\nCasse tout.'" },
    { touch: "fs.writeFileSync('src/calcul.mjs', 'export const casse = ;');" },
    { touch: 'process.exit(3);' },
    { touch: '' },
  ];
  for (const c of cases) {
    const s = play(t, c);
    assert.equal(s.status, 0, s.out);
    assert.match(s.out, /=== Résultat : commit ===/);
    assert.deepEqual(s.subjects, ['fix(calcul): respecte le plafond', 'base']);
    assert.deepEqual(s.pushed(), s.subjects);
    assert.equal(s.read('src/calcul.mjs'), FIXED);
    assert.equal(s.git('status', '--porcelain').trim(), '');
    assert.deepEqual(s.created, ['un plafond négatif reste accepté.']);
    assert.equal(s.last.outcome, 'commit');
    assert.equal(s.last.interrupted, false);
    assert.equal(s.last.retouche, 'abandonnée');
    const patches = path.join(s.dir, '.auto-improve', 'patches');
    assert.deepEqual(fs.existsSync(patches) ? fs.readdirSync(patches) : [], []);
  }
});

test('nouvelle remarque sur la retouche : une issue, pas une retouche sans fin ; et le réglage la coupe', (t) => {
  const s = play(t, { verdict: "'VERDICT: RESERVE\\nPROBLÈME : message peu clair.'" });
  assert.equal(s.subjects.length, 3, s.out);
  assert.deepEqual(s.created, ['message peu clair.']);

  const off = play(t, { env: { AIM_RETOUCHE: '0' } });
  assert.equal(off.subjects.length, 2);
  assert.deepEqual(off.created, ['un plafond négatif reste accepté.']);
  assert.equal(off.last.retouche, undefined);
});
