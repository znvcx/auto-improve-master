import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveAgyCommand } from './agy-usage.mjs';
import { resolveCodexCommand } from './codex.mjs';
import { resolveGrokCommand } from './grok.mjs';
import { validateRequestSecurity } from './http-security.mjs';

// Garder l'environnement du poste avant le chargement du .env du serveur.
const environnement = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' };
const chemins = (process.env.PATH || '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
const commandes = { claude: 'claude', agy: resolveAgyCommand(), codex: resolveCodexCommand(), grok: resolveGrokCommand() };
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const executer = promisify(execFile);
const encoder = (script) => Buffer.from(script, 'utf16le').toString('base64');

function resoudreCommande(moteur) {
  const commande = commandes[moteur];
  if (path.isAbsolute(commande)) return fs.existsSync(commande) ? commande : null;
  for (const dir of chemins) {
    for (const extension of ['.exe', '.cmd', '.bat']) {
      const candidate = path.join(dir, commande + extension);
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
    }
  }
  return null;
}

function executerPowerShell(script, variables) {
  return executer(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoder(script)], {
    cwd: path.dirname(powershell),
    env: { ...environnement, ...variables },
    timeout: 10_000,
    windowsHide: true,
  });
}

async function lireAide(commande, args) {
  const { stdout, stderr } = await executerPowerShell('& $env:AIM_NATIVE_EXE ' + args.join(' '), {
    AIM_NATIVE_EXE: commande,
  });
  return stdout + '\n' + stderr;
}

async function ouvrirTerminal(commande, args, dossier) {
  // Set-Location -LiteralPath conserve les crochets et autres caractères spéciaux du dossier.
  const session = [
    'Set-Location -LiteralPath $env:AIM_NATIVE_DIR -ErrorAction Stop',
    '$exe = $env:AIM_NATIVE_EXE',
    'Remove-Item Env:AIM_NATIVE_EXE, Env:AIM_NATIVE_DIR, Env:AIM_NATIVE_PS',
    '& $exe ' + args.join(' '),
  ].join('\n');
  await executerPowerShell(
    "Start-Process -ErrorAction Stop -FilePath $env:AIM_NATIVE_PS" +
    " -WindowStyle Normal -ArgumentList '-NoLogo -NoProfile -NoExit -EncodedCommand " + encoder(session) + "'",
    { AIM_NATIVE_PS: powershell, AIM_NATIVE_EXE: commande, AIM_NATIVE_DIR: dossier },
  );
}

function estLocal(dossier) {
  return typeof dossier === 'string' && !dossier.includes('\0') && path.isAbsolute(dossier) &&
    (process.platform !== 'win32' || /^[a-z]:[/\\]/i.test(dossier));
}

function contient(parent, enfant) {
  const relatif = path.relative(parent, enfant);
  return relatif !== '..' && !relatif.startsWith('..' + path.sep) && !path.isAbsolute(relatif);
}

function conflit(dossier, cheminsActifs) {
  return cheminsActifs.some((actif) => {
    let reel = actif;
    try { reel = fs.realpathSync(actif); } catch { /* repli sur le chemin connu du serveur */ }
    return contient(reel, dossier) || contient(dossier, reel);
  });
}

export async function handleNativeLaunch(req, res, {
  port, readJsonBody, sendJson, activePaths, platform = process.platform,
  resolveCommand = resoudreCommande, probe = lireAide, launch = ouvrirTerminal,
}) {
  const repondre = (statut, data) => sendJson(res, statut, data);
  const erreurSecurite = validateRequestSecurity(req, port);
  if (erreurSecurite) return repondre(erreurSecurite.status, { error: erreurSecurite.error });
  if (req.headers.origin !== new URL('http://' + req.headers.host).origin) {
    return repondre(403, { error: 'L’origine doit correspondre à l’adresse locale du tableau de bord.' });
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  const { moteur, mode, dossier } = body;
  if (Object.keys(body).length !== 3 || typeof moteur !== 'string' ||
      !Object.hasOwn(commandes, moteur) || (mode !== 'local' && mode !== 'distant') || !estLocal(dossier)) {
    return repondre(400, { error: 'Choisis un moteur, un mode et le chemin complet d’un dossier local.' });
  }

  if (moteur === 'grok' && mode === 'distant') {
    return repondre(422, { error: 'Grok n’a pas de contrôle distant. Choisis la session locale.' });
  }

  let reel;
  try {
    reel = await fs.promises.realpath(dossier);
    if (!estLocal(reel) || !(await fs.promises.stat(reel)).isDirectory()) throw new Error();
    await fs.promises.access(reel, fs.constants.R_OK | fs.constants.X_OK);
  } catch {
    return repondre(400, { error: 'Le dossier local est introuvable ou inaccessible.' });
  }
  const verifierConflit = () => conflit(reel, activePaths());
  const msgConflit = { error: 'Une étape est en cours dans cet espace de travail.' };
  if (verifierConflit()) return repondre(409, msgConflit);

  const codex = moteur === 'codex';
  const option = codex ? '--no-daemon' : '--remote-control';
  const args = mode === 'local' ? [] : codex ? ['remote-control', option] : [option];
  if (platform !== 'win32') {
    const chemin = "'" + reel.replaceAll("'", "'\\''") + "'";
    return repondre(200, { commande: 'cd -- ' + chemin + ' && ' + [moteur, ...args].join(' ') });
  }
  try {
    const commande = resolveCommand(moteur);
    if (!commande) return repondre(404, { error: 'Moteur introuvable. Vérifie son installation et relance Auto-Improve Master.' });
    if (mode === 'distant') {
      const aide = await probe(commande, codex ? ['remote-control', '--help'] : ['--help']).catch(() => '');
      if (!aide.split(/\s+/).includes(option)) {
        return repondre(422, { error: 'Cette installation n’annonce pas l’option de contrôle distant. Essaie le mode local.' });
      }
    }
    if (verifierConflit()) return repondre(409, msgConflit);
    await launch(commande, args, reel);
    return repondre(202, { dossier: reel });
  } catch {
    return repondre(502, { error: 'Windows n’a pas pu ouvrir le terminal PowerShell.' });
  }
}
