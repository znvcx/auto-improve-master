import { spawn as nodeSpawn } from 'node:child_process';

// Empêche la mise en veille automatique de Windows pendant un cycle (pas la veille demandée à la main).
// Le processus attend sur son entrée standard : si le serveur meurt, elle se ferme et il s'arrête.
const SCRIPT = `
$api = Add-Type -Name Power -Namespace Aim -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void]$api::SetThreadExecutionState([uint32]'0x80000001')
[void][Console]::In.ReadLine()
`;

let child = null;

/** `spawn` et `platform` sont injectables pour les tests. */
export function keepAwake({ spawn = nodeSpawn, platform = process.platform, log = console.error } = {}) {
  if (child || platform !== 'win32') return;
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  });
  child = proc;
  let stderr = '';
  proc.stderr?.on('data', (chunk) => {
    if (stderr.length < 4000) stderr += chunk;
  });
  proc.on('error', (err) => {
    log('Impossible de bloquer la mise en veille :', err.message);
    if (child === proc) child = null;
  });
  // Un PowerShell qui s'arrête seul est oublié : le prochain keepAwake() en relance un.
  proc.on('exit', (code) => {
    if (child === proc) {
      child = null;
      if (code !== 0) log(`Blocage de la mise en veille interrompu (code ${code}).${stderr.trim() ? ` ${stderr.trim()}` : ''}`);
    }
  });
  proc.stdin.on('error', () => {});
  // Il ne retient pas AIM : quand le serveur s'arrête, son entrée se ferme et il s'arrête aussi.
  for (const ref of [proc, proc.stdin, proc.stderr]) ref?.unref?.();
}

export function allowSleep() {
  child?.stdin.end('\n');
  child = null;
}
