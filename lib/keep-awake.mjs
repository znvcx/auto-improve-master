import { spawn } from 'node:child_process';

// Empêche la mise en veille automatique de Windows pendant un cycle (pas la veille demandée à la main).
// Le processus attend sur son entrée standard : si le serveur meurt, elle se ferme et il s'arrête.
const SCRIPT = `
$api = Add-Type -Name Power -Namespace Aim -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void]$api::SetThreadExecutionState([uint32]'0x80000001')
[void][Console]::In.ReadLine()
`;

let child = null;

export function keepAwake() {
  if (child || process.platform !== 'win32') return;
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
  });
  child.on('error', (err) => {
    console.error('Impossible de bloquer la mise en veille :', err.message);
    child = null;
  });
  child.stdin.on('error', () => {});
}

export function allowSleep() {
  child?.stdin.end('\n');
  child = null;
}
