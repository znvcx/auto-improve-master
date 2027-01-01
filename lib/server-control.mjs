import { spawn as nodeSpawn } from 'node:child_process';

/**
 * Arrête proprement le processus enfant actif (IA, git, déploiement) et nettoie son verrou.
 */
export async function stopActiveChild(activeChild, activeStep, {
  runSync,
  runAsync,
  removeRunLock,
  platform = process.platform,
  activeChildren = [],
  activeSteps = [],
} = {}) {
  const children = [...new Set([
    ...(activeChildren || []),
    ...(activeChild ? [activeChild] : []),
  ])].filter((child) => child?.pid);

  await Promise.allSettled(children.map(async (child) => {
    try {
      if (platform === 'win32' && runAsync) {
        const res = await runAsync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
        if (res && res.status !== 0) {
          child.kill('SIGKILL');
        }
      } else if (platform === 'win32' && runSync) {
        runSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      // Le processus peut déjà être terminé.
    }
  }));
  const unlockedPaths = new Set();
  const steps = [
    ...(activeSteps || []),
    ...(activeStep ? [activeStep] : []),
  ];
  for (const step of steps) {
    if (!step?.projectPath || step.kind === 'prs' || step.kind === 'deploy') continue;
    if (unlockedPaths.has(step.projectPath)) continue;
    unlockedPaths.add(step.projectPath);
    if (removeRunLock) {
      await removeRunLock(step.projectPath).catch((err) => {
        console.error(`Impossible de supprimer le verrou d'exécution de ${step.projectId} :`, err);
      });
    }
  }
}

/**
 * Ferme les timers, le processus keep-awake, les clients SSE et le serveur HTTP.
 */
export async function shutdownServer({
  server,
  clients = [],
  saveTimer = null,
  pilotTimer = null,
  sseHeartbeatTimer = null,
  persistRun = null,
  allowSleep = null,
  activeChild = null,
  activeChildren = [],
  activeStep = null,
  activeSteps = [],
  runSync = null,
  runAsync = null,
  removeRunLock = null,
  platform = process.platform,
  closeTimeoutMs = 500,
} = {}) {
  if (saveTimer) clearInterval(saveTimer);
  if (pilotTimer) clearInterval(pilotTimer);
  if (sseHeartbeatTimer) clearInterval(sseHeartbeatTimer);

  try {
    await persistRun?.();
  } catch {
    // Ne bloque pas l'arrêt si l'historique échoue.
  }

  await stopActiveChild(activeChild, activeStep, {
    runSync,
    runAsync,
    removeRunLock,
    platform,
    activeChildren,
    activeSteps,
  });

  try {
    allowSleep?.();
  } catch {
    // Ignorer si déjà relâché.
  }

  for (const client of clients) {
    try {
      client.end();
    } catch {
      // Ignorer un flux déjà fermé.
    }
  }
  if (typeof clients.clear === 'function') {
    clients.clear();
  }

  if (!server) return;

  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(done, closeTimeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      server.closeAllConnections?.();
      server.close(() => {
        clearTimeout(timer);
        done();
      });
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

/**
 * Relance le serveur en arrière-plan sans ouvrir un second onglet de navigateur.
 */
export function spawnDetachedServer({
  execPath = process.execPath,
  entryFile,
  cwd,
  env = process.env,
  spawn = nodeSpawn,
} = {}) {
  const child = spawn(execPath, [entryFile, '--no-open'], {
    cwd,
    env: { ...env, AIM_NO_OPEN: '1' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  if (typeof child?.on === 'function') {
    child.on('error', () => {});
  }
  if (typeof child?.unref === 'function') {
    child.unref();
  }
  return child;
}
