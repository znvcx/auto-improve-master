// Correction d'une Pull Request : un moteur IA travaille dans un worktree jetable de la branche de la PR
// (le dossier du projet n'est jamais touché), résout les conflits, vérifie, puis pousse sur la branche de la PR.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_MODELS } from './agy-usage.mjs';
import { codexExecArgs, resolveCodexCommand } from './codex.mjs';
import { engineEnv, runAsync, spawnStreaming } from './exec.mjs';
import { grokArgs, resolveGrokCommand, withPromptFile } from './grok.mjs';
import { createStreamJsonPrinter } from './token-usage.mjs';

const CLAUDE_TOOLS = 'Read,Grep,Glob,Edit,Write,Bash(git add:*),Bash(git status:*),Bash(git diff:*),Bash(git commit:*),Bash(git log:*),Bash(npm test:*),Bash(node --test:*)';
const BRANCH_RE = /^[A-Za-z0-9._\/-]+$/;

/** Un motif « node_modules/ » n'ignore qu'un dossier : sous macOS et Linux, le lien partagé partirait dans le commit. */
export async function hideModulesLink(git, dir) {
  const status = await git(['status', '--porcelain', '--', 'node_modules'], dir);
  if (!status.stdout?.trim()) return;
  const found = await git(['rev-parse', '--git-path', 'info/exclude'], dir);
  if (found.status !== 0) throw new Error('le lien node_modules ne peut pas être exclu de Git');
  const file = path.resolve(dir, found.stdout.trim());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, '\n/node_modules\n');
}

export function prFixPrompt(project, pr, { conflicts, checks, hasTests }) {
  return `Tu corriges la Pull Request #${pr.number} « ${pr.title} » du projet ${project.name}. Tu travailles dans une copie de la branche ${pr.headRefName}.
Objectif : rendre cette PR fusionnable dans ${pr.baseRefName}, avec le minimum de changements.
1. ${conflicts.length ? `La fusion de ${pr.baseRefName} a laissé des conflits dans : ${conflicts.join(', ')}. Résous-les en gardant l'intention des deux côtés, puis \`git add\` les fichiers.` : `Aucun conflit avec ${pr.baseRefName}.`}
2. Relis le diff de la PR (git diff origin/${pr.baseRefName}...HEAD) : corrige les vrais bugs, régressions et failles que tu y trouves. Pas de reformatage ni de changement de style.
3. ${hasTests ? 'Lance `npm test` et corrige ce qui échoue.' : 'Aucun test automatique à lancer.'}
${checks ? `Vérifications CI actuelles :\n${checks}\n` : ''}
Quand tout est bon, commite (\`git add -A\` puis \`git commit\`, message en français au format « fix: … »). Ne pousse rien toi-même, ne change pas de branche. Si la PR est déjà correcte et sans conflit, ne modifie rien.`;
}

/** `run` est injectable pour les tests. */
export async function runPrFix(project, stepId, number, { appendLog, setActiveChild, provider = 'claude', model, onUsage, dryRun = false }, run = runAsync) {
  const n = Number(number);
  const log = (t) => appendLog(stepId, `${t}\n`);
  if (!Number.isInteger(n) || n <= 0) return { outcome: 'échec', detail: 'Numéro de PR invalide.' };
  if (provider === 'agy') return { outcome: 'échec', detail: 'La correction de PR n\'est pas prise en charge par Gemini (AGY) : choisis Claude, ChatGPT ou Grok.' };
  const activeModel = (typeof model === 'string' && model.trim()) ? model.trim() : DEFAULT_MODELS[provider];
  const git = (args, cwd = project.path, opts = {}) => run('git', args, cwd, { timeoutMs: 120000, ...opts });

  const view = await run('gh', ['pr', 'view', String(n), '--json', 'number,title,state,isDraft,headRefName,baseRefName,isCrossRepository'], project.path, { timeoutMs: 20000 });
  let pr;
  try { pr = JSON.parse(view.stdout || ''); } catch { pr = null; }
  if (view.status !== 0 || !pr) return { outcome: 'échec', detail: `PR #${n} introuvable : ${(view.stderr || view.stdout || '').trim()}` };
  if (pr.state !== 'OPEN') return { outcome: 'échec', detail: `La PR #${n} n'est plus ouverte.` };
  if (pr.isCrossRepository) return { outcome: 'échec', detail: `La PR #${n} vient d'un fork : impossible de pousser dessus.` };
  if (!BRANCH_RE.test(pr.headRefName) || !BRANCH_RE.test(pr.baseRefName)) return { outcome: 'échec', detail: 'Nom de branche inattendu.' };
  log(`PR #${n} « ${pr.title} » : ${pr.headRefName} → ${pr.baseRefName}`);
  if (dryRun) {
    log(`(simulation : ${provider} [${activeModel}] non lancé)`);
    return { outcome: 'simulation', detail: `PR #${n}` };
  }

  const fetched = await git(['fetch', 'origin', pr.headRefName, pr.baseRefName]);
  if (fetched.status !== 0) return { outcome: 'échec', detail: `git fetch en échec : ${(fetched.stderr || '').trim()}` };
  const dir = path.join(os.tmpdir(), `aim-pr-${n}-${Date.now()}`);
  const added = await git(['worktree', 'add', '--detach', dir, `origin/${pr.headRefName}`]);
  if (added.status !== 0) return { outcome: 'échec', detail: `git worktree en échec : ${(added.stderr || '').trim()}` };

  try {
    const modules = path.join(project.path, 'node_modules');
    if (fs.existsSync(modules)) {
      let linked = false;
      try { fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction'); linked = true; } catch { /* tests sans dépendances partagées */ }
      if (linked) await hideModulesLink(git, dir);
    }
    const startSha = (await git(['rev-parse', 'HEAD'], dir)).stdout.trim();
    const merge = await git(['merge', '--no-edit', `origin/${pr.baseRefName}`], dir);
    const unmerged = async () => (await git(['diff', '--name-only', '--diff-filter=U'], dir)).stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    const conflicts = merge.status === 0 ? [] : await unmerged();
    if (merge.status !== 0 && !conflicts.length) {
      await git(['merge', '--abort'], dir);
      return { outcome: 'échec', detail: `Fusion de ${pr.baseRefName} impossible : ${(merge.stderr || merge.stdout || '').trim().slice(0, 300)}` };
    }
    if (conflicts.length) log(`Conflits à résoudre : ${conflicts.join(', ')}`);

    let hasTests = false;
    try { hasTests = Boolean(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts?.test); } catch { /* pas de package.json */ }
    const checks = ((await run('gh', ['pr', 'checks', String(n)], project.path, { timeoutMs: 20000 })).stdout || '').trim().slice(0, 2000);
    const prompt = prFixPrompt(project, pr, { conflicts, checks, hasTests });

    const printer = createStreamJsonPrinter({ provider, model: activeModel, onText: (t) => appendLog(stepId, t), onUsageEntries: (e) => onUsage?.(e) });
    let cmd = 'claude';
    let args = ['-p', '--model', activeModel, '--effort', 'medium', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', CLAUDE_TOOLS];
    if (provider === 'codex') {
      cmd = resolveCodexCommand();
      args = codexExecArgs(activeModel, 'workspace-write');
    }
    const launch = (command, cliArgs, stdinText) => spawnStreaming(command, cliArgs, dir, { onData: (c) => printer.push(c), onChild: setActiveChild, stdinText, processGroup: true, baseEnv: engineEnv(provider) });
    // Sans bac à sable : le commit écrit dans le dossier Git du projet d'origine. La liste d'autorisations est celle de Claude.
    const code = provider === 'grok'
      ? await withPromptFile(prompt, (file) => launch(resolveGrokCommand(), grokArgs(activeModel, file, { allow: CLAUDE_TOOLS.split(',').filter((t) => t !== 'Glob'), sandbox: false })))
      : await launch(cmd, args, prompt);
    printer.flush();
    if (code !== 0) return { outcome: 'échec', detail: `${provider} s'est terminé avec le code ${code}.` };

    if ((await unmerged()).length) return { outcome: 'échec', detail: 'Des conflits restent non résolus : rien n\'est poussé.' };
    if ((await git(['status', '--porcelain'], dir)).stdout.trim()) {
      await git(['add', '-A'], dir);
      const committed = await git(['commit', '--no-edit', '-m', `fix: correction de la PR #${n}`], dir);
      if (committed.status !== 0) return { outcome: 'échec', detail: `git commit en échec : ${(committed.stderr || committed.stdout || '').trim().slice(0, 300)}` };
    }
    const head = (await git(['rev-parse', 'HEAD'], dir)).stdout.trim();
    if (head === startSha) return { outcome: 'rien à faire', detail: `PR #${n} déjà correcte, sans conflit.` };

    if (hasTests) {
      log('Vérification : npm test …');
      const tests = await run('npm', ['test'], dir, { timeoutMs: 600000, env: engineEnv() });
      appendLog(stepId, `${tests.stdout || ''}${tests.stderr || ''}`.slice(-3000));
      if (tests.status !== 0) return { outcome: 'échec', detail: `npm test en échec : rien n'est poussé sur ${pr.headRefName}.` };
    }
    const pushed = await git(['push', 'origin', `HEAD:refs/heads/${pr.headRefName}`], dir);
    if (pushed.status !== 0) return { outcome: 'échec', detail: `git push en échec : ${(pushed.stderr || '').trim().slice(0, 300)}` };
    return { outcome: 'correction', detail: `PR #${n} corrigée et poussée sur ${pr.headRefName}. Tu peux la fusionner.` };
  } finally {
    // Le lien vers node_modules est retiré seul : jamais question de supprimer les dépendances du projet.
    try { fs.rmdirSync(path.join(dir, 'node_modules')); } catch { /* absent, ou vrai dossier */ }
    await git(['worktree', 'remove', '--force', dir]);
    fs.rmSync(dir, { recursive: true, force: true });
    await git(['worktree', 'prune']);
  }
}
