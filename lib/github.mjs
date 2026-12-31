import { AGY_READ_ONLY, DEFAULT_MODELS, resolveAgyCommand } from './agy-usage.mjs';
import { codexExecArgs, resolveCodexCommand } from './codex.mjs';
import { engineEnv, runAsync, spawnStreaming } from './exec.mjs';
import { createStreamJsonPrinter } from './token-usage.mjs';

function parseGhList(res, label) {
  if (res.status !== 0) {
    return { items: [], error: (res.stderr || res.stdout || `gh ${label} indisponible`).trim() };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    if (!Array.isArray(parsed)) {
      return { items: [], error: `Réponse JSON inattendue pour gh ${label}` };
    }
    return { items: parsed, error: null };
  } catch {
    return { items: [], error: `Réponse JSON invalide pour gh ${label}` };
  }
}

export function parseGithubStatusResults(issuesRes, prsRes) {
  const issuesParsed = parseGhList(issuesRes, 'issue list');
  const prsParsed = parseGhList(prsRes, 'pr list');
  const errors = [issuesParsed.error, prsParsed.error].filter(Boolean);
  return {
    issues: issuesParsed.items,
    prs: prsParsed.items,
    ghError: errors.length ? errors.join(' | ') : null,
  };
}

/** Déduit l'URL HTTPS du dépôt GitHub à partir du remote git ou de « propriétaire/nom ». */
export function githubRepoUrl(remoteUrl, githubRepo = '') {
  const raw = String(remoteUrl || '').trim();
  if (raw) {
    const ssh = raw.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/);
    if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        const cleanPath = u.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
        if (cleanPath && cleanPath !== '/') return `${u.protocol}//${u.host}${cleanPath}`;
      }
    } catch {
      // URL non standard ignorée, on tente githubRepo ci-dessous.
    }
  }
  const slug = String(githubRepo || '').trim();
  return /^[\w.-]+\/[\w.-]+$/.test(slug) ? `https://github.com/${slug}` : null;
}

export async function getGithubStatus(repoPath) {
  const [issuesRes, prsRes] = await Promise.all([
    runAsync(
      'gh',
      ['issue', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,labels,url'],
      repoPath,
      { timeoutMs: 20000 },
    ),
    runAsync(
      'gh',
      ['pr', 'list', '--state', 'open', '--limit', '20', '--json', 'number,title,headRefName,baseRefName,url,isDraft'],
      repoPath,
      { timeoutMs: 20000 },
    ),
  ]);

  return parseGithubStatusResults(issuesRes, prsRes);
}

export const MERGE_METHODS = ['merge', 'squash', 'rebase'];

/** Fusionne une PR ouverte et non brouillon (gh pr merge). `run` est injectable pour les tests. */
export async function mergePr(projectPath, number, method = 'merge', run = runAsync) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: 'Numéro de PR invalide.' };
  if (!MERGE_METHODS.includes(method)) return { ok: false, error: 'Mode de fusion inconnu.' };
  const view = await run('gh', ['pr', 'view', String(n), '--json', 'state,isDraft,mergeable'], projectPath, { timeoutMs: 20000 });
  let info;
  try {
    info = JSON.parse(view.stdout || '');
  } catch {
    return { ok: false, error: (view.stderr || view.stdout || 'PR introuvable.').trim() };
  }
  if (view.status !== 0) return { ok: false, error: (view.stderr || 'PR introuvable.').trim() };
  if (info.state !== 'OPEN') return { ok: false, error: `La PR #${n} n'est plus ouverte.` };
  if (info.isDraft) return { ok: false, error: `La PR #${n} est un brouillon : marque-la comme prête avant de la fusionner.` };
  if (info.mergeable === 'CONFLICTING') return { ok: false, error: `La PR #${n} est en conflit avec sa branche de base : résous le conflit d'abord.` };
  const res = await run('gh', ['pr', 'merge', String(n), `--${method}`], projectPath, { timeoutMs: 60000 });
  if (res.status !== 0) return { ok: false, error: (res.stderr || res.stdout || 'gh pr merge en échec').trim() };
  return { ok: true, output: (res.stdout || res.stderr || '').trim() };
}

export async function runPrAudit(project, stepId, dryRun, { appendLog, setActiveChild, provider = 'claude', model, onUsage }) {
  const activeProvider = Object.hasOwn(DEFAULT_MODELS, provider) ? provider : 'claude';
  const activeModel = (typeof model === 'string' && model.trim()) ? model.trim() : DEFAULT_MODELS[activeProvider];

  const prsRes = await runAsync(
    'gh',
    ['pr', 'list', '--state', 'open', '--limit', '10', '--json', 'number,title,headRefName,baseRefName,url,isDraft'],
    project.path,
    { timeoutMs: 20000 },
  );
  if (prsRes.status !== 0) {
    appendLog(stepId, `Impossible de lister les PRs : ${(prsRes.stderr || prsRes.stdout || '').trim()}\n`);
    return { outcome: 'échec', detail: 'gh pr list en échec' };
  }

  let prs;
  try {
    prs = JSON.parse(prsRes.stdout || '[]');
  } catch {
    prs = null;
  }
  // Une sortie illisible n'est pas « aucune PR » : la revue n'a pas pu se faire.
  if (!Array.isArray(prs)) {
    appendLog(stepId, `Réponse de gh pr list illisible : ${(prsRes.stdout || '').trim().slice(0, 300)}\n`);
    return { outcome: 'échec', detail: 'gh pr list : réponse illisible' };
  }

  if (prs.length === 0) {
    appendLog(stepId, `Aucune Pull Request ouverte sur ${project.name}.\n`);
    return { outcome: 'rien à faire', detail: '0 PR ouverte' };
  }

  appendLog(stepId, `${prs.length} PR(s) ouverte(s) détectée(s) :\n`);
  for (const pr of prs) {
    appendLog(stepId, `  - #${pr.number} [${pr.headRefName} → ${pr.baseRefName}] ${pr.title}${pr.isDraft ? ' (brouillon)' : ''}\n`);
  }

  if (dryRun) {
    appendLog(stepId, `\n(simulation : revue ${activeProvider} [${activeModel}] non lancée)\n`);
    return { outcome: 'simulation', detail: `${prs.length} PR(s) ouverte(s)` };
  }

  const prDetails = (
    await Promise.all(
      prs.map(async (pr) => {
        const [diffRes, checksRes] = await Promise.all([
          runAsync('gh', ['pr', 'diff', String(pr.number)], project.path, { timeoutMs: 20000 }),
          runAsync('gh', ['pr', 'checks', String(pr.number)], project.path, { timeoutMs: 20000 }),
        ]);
        const diff = (diffRes.stdout || '').slice(0, 12000);
        const checks = (checksRes.stdout || checksRes.stderr || '').trim();
        return `### PR #${pr.number}: ${pr.title}\nBranche: ${pr.headRefName} -> ${pr.baseRefName}\nChecks:\n${checks || 'aucun'}\nDiff (tronqué à 12k car.):\n${diff}`;
      }),
    )
  ).join('\n\n---\n\n');

  const prompt = `Tu es en mode revue de Pull Requests pour le projet ${project.name}.
Ne modifie AUCUN fichier et ne fais AUCUN commit/push/merge.
Analyse les PRs ouvertes ci-dessous : identifie les bugs, risques de sécurité, tests manquants ou blocages CI, et donne un verdict concis en français pour chaque PR (Prête à merger / Corrections requises).

${prDetails}`;

  const printer = createStreamJsonPrinter({
    provider: activeProvider,
    model: activeModel,
    onText: (text) => appendLog(stepId, text),
    onUsageEntries: (entries) => onUsage?.(entries),
  });

  // agy sans interface refuse toute commande et s'arrête alors sans réponse. La consigne passe en tête pour survivre à la troncature.
  const fullAgyPrompt = `N'exécute AUCUNE commande (ni git, ni gh, ni shell) : elle serait refusée et ta revue perdue. Utilise uniquement tes outils de lecture et de recherche. Ne rédige pas de plan et ne demande pas de confirmation.\n\n${prompt}`;
  const agyPrompt = fullAgyPrompt.length > 24000 ? `${fullAgyPrompt.slice(0, 24000)}\n\n[Diff tronqué pour respecter la limite de ligne de commande]` : fullAgyPrompt;
  let cmd = 'claude';
  let cliArgs = [
    '-p',
    '--model', activeModel,
    '--effort', 'medium',
    '--no-session-persistence',
    '--output-format', 'stream-json',
    '--verbose',
    '--allowedTools', 'Read,Grep,Glob',
  ];
  if (activeProvider === 'agy') {
    cmd = resolveAgyCommand();
    cliArgs = ['--model', activeModel, '--effort', 'medium', ...AGY_READ_ONLY, '--output-format', 'stream-json', '-p', agyPrompt];
  } else if (activeProvider === 'codex') {
    cmd = resolveCodexCommand();
    cliArgs = codexExecArgs(activeModel, 'read-only');
  }

  const code = await spawnStreaming(
    cmd,
    cliArgs,
    project.path,
    {
      onData: (c) => printer.push(c),
      onChild: setActiveChild,
      processGroup: true,
      baseEnv: engineEnv(activeProvider),
      stdinText: activeProvider === 'agy' ? undefined : prompt,
    },
  );
  printer.flush();

  return {
    outcome: code === 0 ? 'revue' : 'échec',
    detail: `${prs.length} PR(s) analysée(s)`,
  };
}
