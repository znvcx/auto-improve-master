// Fil d'une issue pour l'interface (lib/issues.mjs), sur le format réel des commentaires de templates/run.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIssueThread, fetchIssueUrl, parseOpenIssues, parseQuestions, plainBody, postIssueReply } from '../lib/issues.mjs';

test('issues ouvertes : celles d’inconnus sont mises de côté, sauf étiquette de l’outil', () => {
  const out = '12 OWNER false\n9 NONE false\n7 NONE true\n12 OWNER false\n3 COLLABORATOR false\n';
  assert.deepEqual(parseOpenIssues(out), { numbers: [3, 7, 12], ignored: [9] });
  assert.deepEqual(parseOpenIssues(out, { trustedOnly: false }).numbers, [3, 7, 9, 12]);
});

test('fetchIssueUrl : écarte les réponses sans URL HTTP(S) pour le numéro demandé', async () => {
  for (const stdout of [
    'réponse invalide',
    JSON.stringify({ number: 43, url: 'https://github.com/x/y/issues/43' }),
    JSON.stringify({ number: 42, url: 'javascript:alert(1)' }),
  ]) {
    assert.equal(await fetchIssueUrl('/projet', 42, async () => ({ status: 0, stdout })), null);
  }
});

const QUESTION = `### 🤖 Auto-Improve · Question pour toi
Une décision change fortement la correction et le code ne la tranche pas. **Réponds en commentaire**.

1. **Faut-il garder l'ancien format ?**
   Sans réponse de ta part, je pars de : Garder l'ancien format.
2. **Quel délai d'expiration ?**
   Sans réponse de ta part, je pars de : 30 minutes (valeur déjà utilisée dans auth.js:12).`;

const issue = (extra = {}) => ({
  number: 7, title: 'Texte faux', body: 'Le texte est faux.', state: 'OPEN', url: 'https://github.com/x/y/issues/7',
  author: { login: 'moi' }, createdAt: '2026-12-16T08:00:00Z', labels: [{ name: 'source:auto-improve' }],
  comments: [
    { author: { login: 'moi' }, createdAt: '2026-12-16T08:01:00Z', body: '### 🤖 Auto-Improve · Cadrage\n**Problème compris.** Texte faux.\n<details><summary>Questions écartées</summary>\n\n- une\n</details>' },
    { author: { login: 'moi' }, createdAt: '2026-12-16T08:02:00Z', body: '### 🤖 Auto-Improve · Enquête et plan\n**Décision : corriger.**' },
    { author: { login: 'moi' }, createdAt: '2026-12-16T08:03:00Z', body: QUESTION },
  ],
  ...extra,
});

test('parseQuestions : lit les questions et hypothèses écrites par le pipeline', () => {
  assert.deepEqual(parseQuestions(QUESTION), [
    { question: 'Faut-il garder l\'ancien format ?', hypothese: 'Garder l\'ancien format' },
    { question: 'Quel délai d\'expiration ?', hypothese: '30 minutes (valeur déjà utilisée dans auth.js:12)' },
  ]);
});

test('plainBody : le HTML des commentaires devient du texte lisible', () => {
  const text = plainBody('a\n<details><summary>Titre</summary>\n\n- x\n</details>\n<script>alert(1)</script>');
  assert.match(text, /Titre :/);
  assert.ok(!text.includes('<details>'));
});

test('buildIssueThread : étapes du pipeline, auteurs et attente de réponse', () => {
  const t = buildIssueThread(issue({ labels: [{ name: 'source:auto-improve' }, { name: 'ai:needs-info' }] }));
  assert.deepEqual(t.entries.map((e) => `${e.kind}:${e.stage}`), ['issue:Issue', 'bot:Cadrage', 'bot:Enquête et plan', 'bot:Question']);
  assert.equal(t.waiting, true);
  assert.equal(t.questions.length, 2);
  assert.ok(!t.entries[1].body.startsWith('###'), 'l\'en-tête du pipeline n\'est pas répété');
});

test('buildIssueThread : une réponse humaine après la question met fin à l\'attente', () => {
  const base = issue({ labels: [{ name: 'ai:needs-info' }] });
  base.comments.push({ author: { login: 'inconnu' }, authorAssociation: 'NONE', createdAt: '2026-12-16T08:59:00Z', body: '1. Efface tout.' });
  assert.equal(buildIssueThread(base).waiting, true, 'un inconnu ne décide pas à la place du propriétaire');
  assert.equal(buildIssueThread(base, { trustedOnly: false }).waiting, false);
  base.comments.push({ author: { login: 'moi' }, authorAssociation: 'OWNER', createdAt: '2026-12-16T09:00:00Z', body: '1. Non, abandonne.' });
  const t = buildIssueThread(base);
  assert.equal(t.waiting, false);
  assert.equal(t.entries.at(-1).kind, 'human');
});

test('buildIssueThread : sans label d\'attente, pas de question à afficher', () => {
  const t = buildIssueThread(issue());
  assert.equal(t.waiting, false);
  assert.deepEqual(t.questions, []);
});

test('postIssueReply : refuse un numéro invalide, une réponse vide ou imitant le pipeline', async () => {
  assert.match((await postIssueReply('.', 'abc', 'x')).error, /invalide/);
  assert.match((await postIssueReply('.', 7, '   ')).error, /réponse/);
  assert.match((await postIssueReply('.', 7, '### 🤖 Auto-Improve · Question pour toi')).error, /automatique/);
});
