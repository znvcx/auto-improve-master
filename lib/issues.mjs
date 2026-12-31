// Fil d'une issue pour l'interface : description, commentaires du pipeline (cadrage, enquête, plan, question, résultat)
// et commentaires de l'utilisateur. Les commentaires du pipeline sont écrits par templates/run.mjs et commencent par BOT_HEADER.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAsync } from './exec.mjs';

export const BOT_HEADER = '### 🤖 Auto-Improve';
const QUESTION_HEADER = `${BOT_HEADER} · Question pour toi`;
export const MAX_REPLY = 6000;
/** Rôles GitHub dont une issue ou une réponse peut guider l'IA. Même liste dans templates/run.mjs. */
export const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const ISSUE_SOURCE = 'source:auto-improve';

/** Requête et lecture des issues ouvertes d'un dépôt : { numbers à traiter, ignored venant de personnes extérieures }. */
export const OPEN_ISSUES_ARGS = [
  'api', '--paginate', 'repos/{owner}/{repo}/issues?state=open&per_page=100',
  '--jq', `.[] | select(.pull_request == null) | "\\(.number) \\(.author_association) \\(any(.labels[]; .name == "${ISSUE_SOURCE}"))"`,
];
export function parseOpenIssues(stdout, { trustedOnly = true } = {}) {
  const numbers = new Set();
  const ignored = new Set();
  for (const line of String(stdout).split('\n')) {
    const [number, role, own] = line.trim().split(' ');
    const n = Number(number);
    if (!Number.isSafeInteger(n) || n <= 0) continue;
    // Seul un membre du dépôt peut poser une étiquette : celle de l'outil vaut accord.
    (!trustedOnly || TRUSTED.includes(role) || own === 'true' ? numbers : ignored).add(n);
  }
  const sorted = (set) => [...set].sort((a, b) => a - b);
  return { numbers: sorted(numbers), ignored: sorted(ignored) };
}

const STAGES = [
  ['Cadrage', 'Cadrage'],
  ['Enquête et plan', 'Enquête et plan'],
  ['Plan', 'Plan'],
  ['Question pour toi', 'Question'],
  ['Découpage', 'Découpage'],
  ['Sans suite', 'Sans suite'],
  ['Correction', 'Correction'],
];

/** Le texte du pipeline est du Markdown avec un peu de HTML (<details>) : on le rend lisible sans interpréter de HTML. */
export function plainBody(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/<summary>([\s\S]*?)<\/summary>/gi, '$1 :')
    .replace(/<\/?details>/gi, '')
    .trim();
}

function stageOf(body) {
  const first = String(body).split('\n', 1)[0];
  const name = first.replace(`${BOT_HEADER} ·`, '').trim();
  return STAGES.find(([key]) => key === name)?.[1] ?? name;
}

/**
 * Questions de la dernière « Question pour toi » : { question, hypothese }.
 * Format écrit par run.mjs : « 1. **question**\n   Sans réponse de ta part, je pars de : hypothèse. »
 */
export function parseQuestions(body) {
  const out = [];
  const re = /^\s*\d+\.\s+\*\*(.+?)\*\*\s*\n\s+Sans réponse de ta part, je pars de : (.+?)\.?\s*$/gm;
  for (const m of String(body).matchAll(re)) out.push({ question: m[1].trim(), hypothese: m[2].trim() });
  return out;
}

/** Transforme la sortie de `gh issue view --json …` en fil d'entrées triées et en état d'attente. */
export function buildIssueThread(issue, { trustedOnly = true } = {}) {
  const comments = Array.isArray(issue.comments) ? issue.comments : [];
  const entries = [{
    kind: 'issue', author: issue.author?.login ?? '', createdAt: issue.createdAt ?? null, stage: 'Issue', body: plainBody(issue.body) || '(description vide)',
  }];
  let lastQuestion = -1;
  comments.forEach((c, i) => {
    const raw = String(c?.body ?? '');
    const bot = raw.startsWith(BOT_HEADER);
    if (raw.startsWith(QUESTION_HEADER)) lastQuestion = i;
    entries.push({
      kind: bot ? 'bot' : 'human',
      author: c?.author?.login ?? '',
      createdAt: c?.createdAt ?? null,
      stage: bot ? stageOf(raw) : 'Commentaire',
      body: plainBody(bot ? raw.split('\n').slice(1).join('\n') : raw),
    });
  });
  const labels = (issue.labels ?? []).map((l) => l.name);
  const answered = lastQuestion >= 0 && comments.slice(lastQuestion + 1).some((c) => !String(c?.body ?? '').startsWith(BOT_HEADER)
    && (!trustedOnly || c?.viewerDidAuthor === true || TRUSTED.includes(c?.authorAssociation)));
  const waiting = labels.includes('ai:needs-info') && lastQuestion >= 0 && !answered;
  return {
    number: issue.number,
    title: issue.title,
    url: issue.url,
    state: issue.state,
    labels,
    entries,
    waiting,
    questions: waiting ? parseQuestions(comments[lastQuestion].body) : [],
  };
}

export async function fetchIssueUrl(projectPath, number, runner = runAsync) {
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  try {
    const result = await runner(
      'gh', ['issue', 'view', String(number), '--json', 'number,url'], projectPath, { timeoutMs: 5000 },
    );
    if (result.status !== 0) return null;
    const issue = JSON.parse(result.stdout);
    if (issue.number !== number) return null;
    const url = new URL(issue.url);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export async function fetchIssueThread(projectPath, number, options) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { error: 'Numéro d\'issue invalide.' };
  const r = await runAsync(
    'gh',
    ['issue', 'view', String(n), '--json', 'number,title,body,state,url,author,createdAt,labels,comments'],
    projectPath,
    { timeoutMs: 20000 },
  );
  if (r.status !== 0) return { error: (r.stderr || r.stdout || 'gh issue view en échec').trim() };
  try {
    return { thread: buildIssueThread(JSON.parse(r.stdout), options) };
  } catch {
    return { error: 'Réponse JSON invalide pour gh issue view.' };
  }
}

/** Publie la réponse de l'utilisateur en commentaire (avec son compte gh) : le pipeline la lit au prochain passage. */
export async function postIssueReply(projectPath, number, text) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { error: 'Numéro d\'issue invalide.' };
  const body = String(text ?? '').trim().slice(0, MAX_REPLY);
  if (!body) return { error: 'Écris ta réponse.' };
  // Un commentaire qui imiterait ceux du pipeline fausserait la détection des réponses.
  if (body.startsWith(BOT_HEADER)) return { error: 'Cette réponse ressemble à un message automatique : reformule-la.' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-reply-'));
  const file = path.join(dir, 'reponse.md');
  try {
    fs.writeFileSync(file, `${body}\n`);
    const r = await runAsync('gh', ['issue', 'comment', String(n), '--body-file', file], projectPath, { timeoutMs: 20000 });
    if (r.status !== 0) return { error: (r.stderr || r.stdout || 'gh issue comment en échec').trim() };
    return { ok: true, url: r.stdout.trim() };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
