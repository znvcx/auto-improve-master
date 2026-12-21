import assert from 'node:assert/strict';
import test from 'node:test';
import { parseIssueNumberFromUrl, sanitizeIssueLabel } from '../lib/idea.mjs';
import { buildQueue } from '../lib/queue.mjs';

test('batch-issue : parseIssueNumberFromUrl extrait un numéro valide', () => {
  assert.equal(parseIssueNumberFromUrl('https://github.com/org/repo/issues/42'), 42);
  assert.equal(parseIssueNumberFromUrl('https://github.com/org/repo/issues/7/\n'), 7);
  assert.equal(parseIssueNumberFromUrl('https://github.com/org/repo/pull/12'), null);
  assert.equal(parseIssueNumberFromUrl(''), null);
});

test('batch-issue : sanitizeIssueLabel protège contre les valeurs invalides', () => {
  assert.equal(sanitizeIssueLabel('source:auto-improve'), 'source:auto-improve');
  assert.equal(sanitizeIssueLabel('ai:batch'), 'ai:batch');
  assert.equal(sanitizeIssueLabel('  --force '), 'source:auto-improve');
  assert.equal(sanitizeIssueLabel('ligne1\nligne2'), 'source:auto-improve');
  assert.equal(sanitizeIssueLabel(''), 'source:auto-improve');
});

test('batch-issue : buildQueue accepte une specificIssue distincte par projet', () => {
  const projects = [
    { id: 'alpha', name: 'Alpha', path: '/tmp/alpha' },
    { id: 'beta', name: 'Beta', path: '/tmp/beta' },
  ];
  const queue = buildQueue({
    projects: ['alpha', 'beta'],
    perProject: {
      alpha: { specificIssue: 11 },
      beta: { specificIssue: 27 },
    },
    provider: 'claude',
  }, projects);

  assert.equal(queue.length, 2);
  assert.equal(queue[0].projectId, 'alpha');
  assert.equal(queue[0].kind, 'issue');
  assert.equal(queue[0].issueNumber, 11);
  assert.ok(queue[0].args.includes('--issue'));
  assert.ok(queue[0].args.includes('11'));

  assert.equal(queue[1].projectId, 'beta');
  assert.equal(queue[1].kind, 'issue');
  assert.equal(queue[1].issueNumber, 27);
  assert.ok(queue[1].args.includes('27'));
});
