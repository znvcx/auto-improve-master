/* Assistant de configuration : prérequis, projets, clés et aide. Chargé après app.js, dont il reprend $, esc et postJson. */

const setupModal = $('setup-modal');
const setupNav = $('setup-nav');
const setupBody = $('setup-body');
const setupButton = $('btn-setup');
const dialogueNatif = $('native-modal');
const dossierNatif = $('native-dir');
const modeNatif = $('native-mode');
const navigateurNatif = $('native-browser');
const retourNatif = $('native-status');
const commandeNative = $('native-command');
const lancerNatif = $('native-submit');
let moteurNatif;
let lectureNative = 0;
let fermetureNative = 0;

const indicationsNatives = {
  claude: 'Le contrôle distant exige un compte claude.ai éligible. Une connexion par clé API seule permet la session locale.',
  agy: 'Retrouve la session dans Antigravity avec un compte qui a accès au contrôle distant.',
  grok: '',
  codex: 'Le contrôle distant de Codex est expérimental. Choisis le projet dans le client distant.',
};

function actualiserModeNatif() {
  $('native-note').textContent = modeNatif.value === 'distant' ? indicationsNatives[moteurNatif] : '';
  retourNatif.textContent = '';
  commandeNative.hidden = true;
}

const titresNatifs = {
  claude: 'Terminal Claude',
  agy: 'Terminal Gemini (AGY)',
  codex: 'Terminal Codex',
  grok: 'Terminal Grok',
};

$('pools').addEventListener('click', (e) => {
  const bouton = e.target.closest('[data-native]');
  if (!bouton) return;
  moteurNatif = bouton.dataset.native;
  const choisis = selectedProjectIds();
  dossierNatif.value = choisis.length === 1 ? projectsData.find((p) => p.id === choisis[0]).path : '';
  $('native-projects').innerHTML = projectsData.map((p) =>
    `<option value="${esc(p.path)}" label="${esc(p.name)}"></option>`).join('');
  $('native-title').textContent = titresNatifs[moteurNatif] || bouton.textContent;
  // Grok n'a pas de contrôle distant.
  modeNatif.querySelector('[value="distant"]').disabled = moteurNatif === 'grok';
  modeNatif.value = ['codex', 'grok'].includes(moteurNatif) ? 'local' : 'distant';
  navigateurNatif.hidden = true;
  actualiserModeNatif();
  dialogueNatif.showModal();
});

modeNatif.addEventListener('change', actualiserModeNatif);
dossierNatif.addEventListener('input', actualiserModeNatif);
dialogueNatif.addEventListener('close', () => {
  lectureNative++;
  fermetureNative++;
});

$('native-form').addEventListener('click', async (e) => {
  const bouton = e.target.closest('button');
  if (!bouton) return;
  const { pick, browse } = bouton.dataset;
  if (pick !== undefined || bouton.hasAttribute('data-browse-close')) {
    lectureNative++;
    if (pick !== undefined) {
      dossierNatif.value = pick;
      actualiserModeNatif();
    }
    navigateurNatif.hidden = true;
    dossierNatif.focus();
    return;
  }
  const dir = bouton.hasAttribute('data-native-browse') ? dossierNatif.value
    : bouton.hasAttribute('data-browse-home') ? '' : browse;
  if (dir === undefined) return;
  const lecture = ++lectureNative;
  navigateurNatif.hidden = false;
  navigateurNatif.innerHTML = viewBrowser({ loading: true }, true);
  const resultat = await lireDossiers(dir, bouton.hasAttribute('data-drives'));
  if (lecture === lectureNative) navigateurNatif.innerHTML = viewBrowser(resultat, true);
});

$('native-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (lancerNatif.disabled) return;
  lancerNatif.disabled = true;
  commandeNative.hidden = true;
  retourNatif.textContent = 'Lancement demandé…';
  const fermeture = fermetureNative;
  const demande = { moteur: moteurNatif, mode: modeNatif.value, dossier: dossierNatif.value };
  const { ok, data } = await postJson('/api/native-launch', demande);
  lancerNatif.disabled = false;
  if (!dialogueNatif.open || fermeture !== fermetureNative ||
      demande.mode !== modeNatif.value || demande.dossier !== dossierNatif.value) return;
  retourNatif.textContent = !ok ? data.error || 'Lancement impossible.'
    : data.commande ? 'Exécute cette commande dans ton terminal.' : 'Windows a accepté le lancement. Vérifie la session dans le terminal.';
  if (data.commande) {
    commandeNative.value = data.commande;
    commandeNative.hidden = false;
  }
});

const SETUP_VIEWS = [
  ['welcome', 'Bienvenue'],
  ['prereq', 'Prérequis'],
  ['projects', 'Projets'],
  ['env', 'Clés et réglages'],
  ['help', 'Comment ça marche'],
];
const LEVEL_ICON = { ok: '✓', warn: '!', bad: '✕', off: '–' };

const setupState = {
  data: null,
  view: 'welcome',
  // Formulaire de projet en cours : { mode: 'add' | 'edit', id, path, info, initial, result, error }
  form: null,
  browse: null,
  busy: false,
};

/* ---------- Données ---------- */

async function loadSetup(force = false) {
  try {
    const res = await fetch(`/api/setup${force ? '?force=1' : ''}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erreur serveur (${res.status})`);
    setupState.data = data;
  } catch (err) {
    setupState.data = { error: err.message, prerequisites: [], projects: [], env: { values: {} } };
  }
  renderSetupBadge();
  return setupState.data;
}

function prereqLevel() {
  const items = setupState.data?.prerequisites || [];
  if (items.some((i) => i.level === 'bad')) return 'bad';
  if (items.some((i) => i.level === 'warn')) return 'warn';
  return items.length ? 'ok' : '';
}

function projectIssues() {
  return (setupState.data?.projects || []).filter((p) => !p.exists || p.runner !== 'à jour').length;
}

function renderSetupBadge() {
  const bad = prereqLevel() === 'bad' || !(setupState.data?.projects || []).length;
  setupButton.classList.toggle('has-alert', bad);
  setupButton.title = bad ? 'Configuration à terminer' : 'Prérequis, projets, clés d’API et aide';
}

/* ---------- Navigation ---------- */

function openSetup(view) {
  if (view) setupState.view = view;
  if (!setupModal.open) setupModal.showModal();
  renderSetup();
  loadSetup().then(renderSetup);
}

function goSetup(view) {
  setupState.view = view;
  if (view !== 'project') setupState.browse = null;
  renderSetup();
  setupBody.scrollTop = 0;
  setupBody.focus({ preventScroll: true });
}

function navBadge(view) {
  const d = setupState.data;
  if (!d) return '';
  if (view === 'prereq') {
    const lvl = prereqLevel();
    return lvl ? `<span class="su-dot su-${lvl}" aria-label="${lvl === 'ok' ? 'tout est prêt' : 'à vérifier'}">${LEVEL_ICON[lvl]}</span>` : '';
  }
  if (view === 'projects') {
    const n = d.projects.length;
    const issues = projectIssues();
    return `<span class="su-count ${n === 0 || issues ? 'su-warn' : ''}">${n}</span>`;
  }
  return '';
}

function renderSetup() {
  const current = setupState.view === 'project' ? 'projects' : setupState.view;
  setupNav.innerHTML = SETUP_VIEWS.map(([id, label], i) => `
    <button type="button" data-view="${id}" aria-current="${id === current ? 'step' : 'false'}">
      <span class="su-step">${i + 1}</span><span>${label}</span>${navBadge(id)}
    </button>`).join('');
  const views = { welcome: viewWelcome, prereq: viewPrereq, projects: viewProjects, project: viewProject, env: viewEnv, help: viewHelp };
  setupBody.innerHTML = setupState.data?.error && setupState.view !== 'help'
    ? `<div class="su-alert su-bad">Lecture de la configuration impossible : ${esc(setupState.data.error)}</div>`
    : (setupState.data ? views[setupState.view]() : '<p class="muted">Lecture de la configuration…</p>');
}

/* ---------- Petits composants ---------- */

function copyBlock(text) {
  return `<div class="su-cmd"><pre>${esc(text)}</pre><button type="button" class="btn btn-sm" data-copy="${esc(text)}">Copier</button></div>`;
}

function tip(html) {
  return `<p class="su-tip">${html}</p>`;
}

function field(label, control, help = '') {
  return `<label class="su-field"><span class="su-label">${label}</span>${control}${help ? `<small class="muted">${help}</small>` : ''}</label>`;
}

function renderSshTestResult(result) {
  if (!result) return '';
  if (result.ok) return `<div class="su-alert su-ok">${esc(result.message)}</div>`;
  return `<div class="su-alert su-bad">
    <strong>${esc(result.message)}</strong>
    ${result.hint ? `<p>${esc(result.hint)}</p>` : ''}
    ${result.detail ? `<small class="muted">Détail SSH : <code>${esc(result.detail)}</code></small>` : ''}
  </div>`;
}

function yunohostSshGuide() {
  const win = setupState.data?.platform === 'win32';
  const sshDir = win ? '%USERPROFILE%\\.ssh' : '~/.ssh';
  const pubCmd = win ? 'type %USERPROFILE%\\.ssh\\id_ed25519.pub' : 'cat ~/.ssh/id_ed25519.pub';
  const sshConfigExample = `Host yunohost\n  HostName IP_DE_TON_SERVEUR\n  User admin\n  IdentityFile ~/.ssh/id_ed25519`;
  const sudoCmd = 'echo "admin ALL=(root) NOPASSWD: /usr/bin/yunohost" | sudo tee /etc/sudoers.d/auto-improve-yunohost';
  return `
    <details class="su-faq">
      <summary>Pas à pas : configurer la connexion SSH vers YunoHost</summary>
      <div>
        <p>Le déploiement automatique utilise <code>ssh -o BatchMode=yes</code> : il ne peut pas demander de mot de passe. Voici la procédure à suivre une seule fois pour ton serveur :</p>
        <ol class="su-guide-steps">
          <li>
            <strong>Créer une clé SSH sur cet ordinateur (si tu n’en as pas déjà une)</strong><br>
            Ouvre un terminal et lance cette commande (appuie sur Entrée à chaque question pour laisser la phrase secrète vide) :
            ${copyBlock('ssh-keygen -t ed25519')}
          </li>
          <li>
            <strong>Copier ta clé publique sur le serveur YunoHost</strong><br>
            Affiche ta clé publique :
            ${copyBlock(pubCmd)}
            Connecte-toi au serveur YunoHost (en SSH ou depuis la console de ton hébergeur) et ajoute cette ligne dans <code>~/.ssh/authorized_keys</code> de ton utilisateur SSH (<code>admin</code> ou <code>root</code>).
          </li>
          <li>
            <strong>Créer un alias dans <code>${esc(sshDir)}${win ? '\\config' : '/config'}</code></strong><br>
            Crée ou complète le fichier <code>${esc(sshDir)}${win ? '\\config' : '/config'}</code> avec ce bloc (remplace <code>IP_DE_TON_SERVEUR</code> et <code>User</code> ; ajoute <code>Port 2222</code> si ton port SSH n’est pas 22) :
            ${copyBlock(sshConfigExample)}
            Tu pourras ensuite écrire simplement <code>yunohost</code> dans « Hôte SSH du serveur » (au lieu d’une adresse IP brute).
          </li>
          <li>
            <strong>Autoriser <code>yunohost</code> sans mot de passe <code>sudo</code> (si <code>User</code> n’est pas <code>root</code>)</strong><br>
            Sur le serveur YunoHost, exécute (remplace <code>admin</code> par ton utilisateur) :
            ${copyBlock(sudoCmd)}
          </li>
          <li>
            <strong>Approuver le serveur une première fois et tester</strong><br>
            Dans un terminal, lance <code>ssh yunohost</code> et réponds <code>yes</code> si l’empreinte est demandée, puis clique sur <strong>Tester SSH</strong> ci-dessus.
          </li>
        </ol>
      </div>
    </details>`;
}

/* ---------- 1. Bienvenue ---------- */

function viewWelcome() {
  const d = setupState.data;
  const lvl = prereqLevel();
  const n = d.projects.length;
  const step = (done, title, text, view, action) => `
    <li class="${done ? 'is-done' : ''}">
      <span class="su-check" aria-hidden="true">${done ? '✓' : ''}</span>
      <div><strong>${title}</strong><p class="muted">${text}</p></div>
      ${view ? `<button type="button" class="btn btn-sm ${done ? '' : 'btn-primary'}" data-view="${view}">${action}</button>` : ''}
    </li>`;
  return `
    <h3>Bienvenue dans Auto-Improve Master</h3>
    <p>Cet outil confie à une IA (Claude, ChatGPT, Gemini ou Grok) de <strong>petites améliorations de tes projets</strong>, une à la fois :
      corriger un bug, combler une faille, ajouter un test, mettre la doc à jour… Chaque changement est vérifié par tes propres tests,
      puis enregistré dans un commit sur ta machine. <strong>Rien n’est envoyé sur GitHub sans que tu cliques sur « Pousser ».</strong></p>
    <ol class="su-steps">
      ${step(lvl === 'ok' || lvl === 'warn', 'Vérifier ton poste', lvl === 'bad' ? 'Il manque quelque chose : on t’explique quoi installer.' : 'Les outils nécessaires sont là.', 'prereq', lvl === 'bad' ? 'Voir ce qui manque' : 'Revoir')}
      ${step(n > 0, 'Ajouter un projet', n ? `${n} projet${n > 1 ? 's' : ''} configuré${n > 1 ? 's' : ''}.` : 'Choisis un dossier : l’outil devine le reste, tu n’as qu’à relire.', 'projects', n ? 'Gérer' : 'Ajouter')}
      ${step(n > 0 && d.projects.every((p) => p.claudeTrusted !== false), 'Approuver chaque projet dans Claude Code', 'Pour chaque projet : ouvre un terminal dans son dossier, lance <code>claude</code> une fois et accepte la confiance du dossier (« Yes, I trust this folder »), puis quitte avec <code>/exit</code>. Sans cela, Claude Code ignore les réglages du projet et des passes échouent.', 'projects', 'Voir les projets')}
      ${step(false, 'Lancer un premier cycle', 'Ferme cette fenêtre, choisis l’IA, coche ton projet, garde 1 passe et active « Simulation » pour voir sans rien modifier. Puis relance sans simulation.', '', '')}
    </ol>
    ${tip('Une question en route ? La rubrique <a href="#" data-view="help">Comment ça marche</a> explique chaque option et les messages d’erreur courants.')}`;
}

/* ---------- 2. Prérequis ---------- */

function viewPrereq() {
  const items = setupState.data.prerequisites;
  const cards = items.map((i) => `
    <li class="su-item su-${i.level}">
      <span class="su-dot su-${i.level}" aria-hidden="true">${LEVEL_ICON[i.level]}</span>
      <div class="su-item-main">
        <strong>${esc(i.label)}</strong> <span class="muted">${esc(i.detail)}</span>
        ${i.help && i.level !== 'ok' ? `<div class="su-help">
          <p>${esc(i.help.text)}${i.help.url ? ` <a href="${esc(safeUrl(i.help.url))}" target="_blank" rel="noreferrer">${esc(new URL(i.help.url).host)} ↗</a>` : ''}</p>
          ${i.help.command ? copyBlock(i.help.command) : ''}
        </div>` : ''}
      </div>
    </li>`).join('');
  const lvl = prereqLevel();
  const summary = lvl === 'bad'
    ? '<div class="su-alert su-bad">Il manque au moins un élément indispensable (en rouge). Installe-le, puis clique sur « Revérifier ».</div>'
    : lvl === 'warn'
      ? '<div class="su-alert su-warn">L’essentiel est là. Les points en orange limitent certaines fonctions : tu peux continuer et y revenir plus tard.</div>'
      : '<div class="su-alert su-ok">Tout est prêt.</div>';
  return `
    <div class="su-head"><h3>Prérequis</h3><button type="button" class="btn btn-sm" data-act="recheck">Revérifier</button></div>
    ${summary}
    <ul class="su-list">${cards}</ul>
    ${tip('Un seul moteur d’IA suffit. Les commandes s’exécutent dans un terminal : <em>PowerShell</em> sous Windows, <em>Terminal</em> sous macOS ou Linux.')}
    ${tip('<strong>Claude Code : approuve chaque projet une fois.</strong> Après la connexion, ouvre un terminal <em>dans le dossier de chaque projet</em>, lance <code>claude</code>, accepte « faire confiance à ce dossier », puis quitte avec <code>/exit</code>. Les passes automatiques ignorent sinon les réglages du projet (<code>.claude/settings.json</code>). Étape inutile avec Codex ou Antigravity.')}
    ${tip('<strong>Tu viens d’installer un outil et il reste introuvable ?</strong> Ferme l’outil (la fenêtre du serveur, ou Ctrl+C dans le terminal) et relance-le : il ne voit les nouveaux programmes qu’au démarrage.')}
    <div class="su-actions"><button type="button" class="btn btn-primary" data-view="projects">Continuer : les projets</button></div>`;
}

/* ---------- 3. Projets ---------- */

function runnerLine(p) {
  if (!p.exists) return `<span class="flag-bad">Dossier introuvable : ${esc(p.path)}</span>`;
  if (p.runner === 'absent') return '<span class="flag-bad">Pas encore préparé : ouvre « Modifier » puis « Enregistrer »</span>';
  if (p.runner === 'ancien') return '<span class="flag-warn">Le script de l’outil dans ce projet est d’une version plus ancienne</span> <button type="button" class="btn btn-sm" data-act="runner">Mettre à jour</button>';
  const wrong = p.currentBranch && p.currentBranch !== p.branch
    ? ` · <span class="flag-warn" title="Au lancement, l’outil bascule sur la branche de travail si tu n’as pas de modifications en cours">actuellement sur ${esc(p.currentBranch)}</span>`
    : '';
  const untrusted = p.claudeTrusted === false
    ? `<div class="flag-warn">Claude Code n’a pas encore approuvé ce dossier : ses réglages sont ignorés et des passes peuvent échouer. Dans un terminal, ouvre ce dossier, lance <code>claude</code> une fois et accepte la confiance (voir « Comment ça marche »).</div>`
    : '';
  return `<span class="su-ok-text">Prêt</span>${wrong}${untrusted}`;
}

function outdatedProjects(projects = setupState.data?.projects || []) {
  return projects.filter((p) => p.exists && p.runner === 'ancien');
}

function hexToHue(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return null;
  const hue = max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60
    : max === g ? ((b - r) / d + 2) * 60
    : ((r - g) / d + 4) * 60;
  return (hue + 360) % 360;
}

function hslToHex(h, s = 72, l = 56) {
  const hue = ((h % 360) + 360) % 360;
  const sat = s / 100;
  const lig = l / 100;
  const k = (n) => (n + hue / 30) % 12;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
}

function pickDistinctColor(existingColors) {
  const hues = existingColors.map(hexToHue).filter((h) => h !== null).sort((a, b) => a - b);
  if (!hues.length) return '#38bdf8';
  let bestGap = 360 - hues[hues.length - 1] + hues[0];
  let bestHue = hues[hues.length - 1] + bestGap / 2;
  for (let i = 1; i < hues.length; i++) {
    const gap = hues[i] - hues[i - 1];
    if (gap > bestGap) { bestGap = gap; bestHue = hues[i - 1] + gap / 2; }
  }
  return hslToHex(bestHue);
}

function otherProjectColors(excludeId) {
  return (setupState.data?.projects || []).filter((p) => p.id !== excludeId).map((p) => p.color);
}

function viewProjects() {
  const { projects, projectsError } = setupState.data;
  const outdated = outdatedProjects(projects);
  const bulkButtons = [
    projects.length >= 2 ? '<button type="button" class="btn btn-sm" data-act="spread-colors">Répartir les couleurs</button>' : '',
    outdated.length >= 2 ? '<button type="button" class="btn btn-sm" data-act="runners-all">Mettre à jour tous les scripts de tous les projets</button>' : '',
  ].filter(Boolean).join('');
  const bulkUpdate = bulkButtons ? `<div class="su-actions">${bulkButtons}</div>` : '';
  const list = projects.map((p) => `
    <li class="su-project" data-id="${esc(p.id)}">
      <span class="su-color" style="background:${esc(p.color)}"></span>
      <div class="su-item-main">
        <strong>${esc(p.name)}</strong> <span class="muted">branche ${esc(p.branch)}${p.deployType !== 'none' ? ` · déploiement ${p.deployType === 'yunohost' ? 'YunoHost' : `GitHub Actions${p.workflow ? ` (${esc(p.workflow)})` : ''}`}` : ''}</span>
        <small class="muted su-path">${esc(p.path)}</small>
        <div>${runnerLine(p)}</div>
      </div>
      <div class="su-row-actions">
        ${p.exists ? '<button type="button" class="btn btn-sm" data-act="edit">Modifier</button>' : ''}
        <button type="button" class="btn btn-sm btn-danger" data-act="remove">Retirer</button>
      </div>
    </li>`).join('');
  return `
    <div class="su-head"><h3>Projets</h3><button type="button" class="btn btn-primary" data-act="add">Ajouter un projet</button></div>
    ${projectsError ? `<div class="su-alert su-bad">${esc(projectsError)}<br><small>Le fichier projects.json, dans le dossier de l’outil, est abîmé. Corrige-le ou supprime-le pour repartir de zéro.</small></div>` : ''}
    ${bulkUpdate}
    ${projects.length ? `<ul class="su-list">${list}</ul>` : `<div class="su-empty">
      <p><strong>Aucun projet pour l’instant.</strong></p>
      <p class="muted">Un projet, c’est un dossier de code suivi par git (un « dépôt »), celui que tu ouvres d’habitude dans ton éditeur.</p>
      <button type="button" class="btn btn-primary" data-act="add">Ajouter mon premier projet</button></div>`}
    ${tip('« Retirer » enlève seulement le projet de cette liste : ses fichiers ne sont pas touchés.')}
    ${tip('<strong>Avec Claude Code :</strong> après avoir ajouté un projet, ouvre un terminal dans son dossier, lance <code>claude</code> une fois et accepte la confiance du dossier. Un avertissement orange apparaît ici tant que ce n’est pas fait.')}`;
}

/* ---------- Formulaire de projet ---------- */

function startProjectForm(mode, project) {
  setupState.form = {
    mode, id: project?.id || null, path: project?.path || '', entry: project || null,
    info: null, error: '', result: null, colorAuto: mode === 'add',
  };
  setupState.browse = null;
  goSetup('project');
  if (project) inspectPath(project.path);
}

async function inspectPath(dir) {
  const form = setupState.form;
  form.path = dir;
  form.error = '';
  form.info = null;
  form.loading = true;
  renderSetup();
  const res = await postJson('/api/setup/inspect', { path: dir, name: form.entry?.name });
  form.loading = false;
  if (!res.ok || !res.data.ok) {
    form.error = res.data.error || 'Analyse impossible.';
    form.notGit = Boolean(res.data.notGit);
    form.pendingInfo = res.data.notGit ? res.data : null;
    form.suggestion = res.data.suggestion || null;
    if (res.data.path) form.path = res.data.path;
  } else {
    form.info = res.data;
    form.path = res.data.path;
    form.notGit = false;
    form.draft = null;
    form.initial = initialValues(res.data, form.entry);
  }
  renderSetup();
}

/** Valeurs de départ du formulaire : réglages existants, sinon ceux devinés par l'outil. */
function initialValues(info, entry) {
  const cfg = info.config || info.proposed;
  const checks = cfg.checks || [];
  const s = info.suggestions || {};
  const protectedPaths = cfg.protectedPaths
    || (info.config ? String(cfg.protectedText || '').split(/\s*,\s*/).filter((x) => x && x !== 'aucun') : info.proposed.protectedPaths);
  const githubRepo = entry?.githubRepo || s.githubRepo || '';
  const suffix = String(window.__yunohostRepoSuffix || s.ynhSuffix || '_ynh').trim() || '_ynh';
  const ynhRepoUrl = entry?.ynhRepoUrl || (githubRepo ? `https://github.com/${githubRepo}${suffix}` : s.ynhRepoUrl || '');
  return {
    name: entry?.name || info.suggestedName,
    color: entry?.color || info.suggestedColor || pickDistinctColor(otherProjectColors(entry?.id)),
    branch: entry?.branch || info.suggestedBranch,
    url: entry?.url || '',
    stack: cfg.stack || '',
    contextFile: cfg.contextFile || 'README.md',
    projectRule: cfg.projectRule || '',
    jsLint: checks.some((c) => c.kind === 'js-lint'),
    phpLint: checks.some((c) => c.kind === 'php-lint'),
    commands: checks.filter((c) => c.command).map((c) => c.command).join('\n'),
    protectedPaths: protectedPaths.join('\n'),
    deployType: entry?.deployType || 'none',
    deployButton: entry?.deployButton !== false,
    workflow: entry?.workflow || info.workflows[0] || '',
    githubRepo,
    ynhAppName: entry?.ynhAppName || s.ynhAppName || '',
    ynhPath: entry?.ynhPath || s.ynhPath || '',
    ynhSshHost: entry?.ynhSshHost || s.ynhSshHost || window.__yunohostDefaultSshHost || '',
    ynhRepoUrl,
    ynhBranch: entry?.ynhBranch || s.ynhBranch || 'main',
  };
}

function formatYnhDeductionSummary(v, info) {
  const suffix = String(window.__yunohostRepoSuffix || info?.suggestions?.ynhSuffix || '_ynh').trim() || '_ynh';
  const repo = String(v.githubRepo || '').trim();
  const deducedUrl = String(v.ynhRepoUrl || '').trim() || (repo ? `https://github.com/${repo}${suffix}` : '');
  const app = String(v.ynhAppName || '').trim() || (repo ? repo.split('/')[1] : '') || 'auto';
  const br = String(v.ynhBranch || '').trim() || 'main';
  return `Dépôt YNH : ${deducedUrl ? esc(deducedUrl) : '<span class="muted">déduit dès que le dépôt GitHub est renseigné</span>'} · App : <code>${esc(app)}</code> · Branche : <code>${esc(br)}</code>`;
}

function viewBrowser(b = setupState.browse, natif = false) {
  if (!b) return '';
  if (b.loading) return '<div class="su-browser"><p class="muted">Lecture du dossier…</p></div>';
  if (b.error) return `<div class="su-browser"><p class="flag-bad">${esc(b.error)}</p><button type="button" class="btn btn-sm" data-browse-home>Revenir au dossier personnel</button></div>`;
  const rows = b.entries.map((e) => `
    <li><button type="button" data-browse="${esc(e.path)}" class="${e.isGit ? 'is-git' : ''}">
      <span aria-hidden="true">${e.isGit ? '◆' : '▸'}</span> ${esc(e.name)}${e.isGit ? ' <small>dépôt git</small>' : ''}</button></li>`).join('');
  const up = b.parent !== null && b.parent !== undefined
    ? `<button type="button" class="btn btn-sm" data-browse="${esc(b.parent)}" ${b.parent === '' ? 'data-drives' : ''}>↑ Dossier parent</button>` : '';
  return `<div class="su-browser">
    <div class="su-browser-bar">${up}<button type="button" class="btn btn-sm" data-browse-home>Dossier personnel</button>
      <code title="${esc(b.dir)}">${esc(b.dir || 'Lecteurs')}</code></div>
    <ul>${rows || '<li class="muted">Aucun sous-dossier.</li>'}</ul>
    <div class="su-browser-bar">
      ${b.dir ? `<button type="button" class="btn btn-sm btn-primary" data-pick="${esc(b.dir)}">Choisir ce dossier${natif || b.isGit ? '' : ' (pas un dépôt git)'}</button>` : ''}
      <button type="button" class="btn btn-sm" data-browse-close>Fermer</button>
      ${natif ? '' : '<small class="muted">◆ = dépôt git. Clique un dépôt pour le choisir directement, un autre dossier pour y entrer.</small>'}
    </div></div>`;
}

async function lireDossiers(dir, drives = false) {
  try {
    const q = new URLSearchParams({ dir: dir || '' });
    if (drives) q.set('drives', '1');
    const res = await fetch(`/api/setup/browse?${q}`, { headers: adminTokenHeader() });
    const data = await res.json();
    return res.ok ? data : { error: data.error || 'Lecture impossible.' };
  } catch {
    return { error: 'Serveur injoignable.' };
  }
}

async function browseTo(dir, drives = false) {
  setupState.browse = { loading: true };
  renderSetup();
  setupState.browse = await lireDossiers(dir, drives);
  renderSetup();
}

function folderStep() {
  const f = setupState.form;
  const win = setupState.data.platform === 'win32';
  const example = win ? 'C:\\Users\\toi\\projets\\mon-site' : '~/projets/mon-site';
  const howToCopy = win
    ? 'Dans l’Explorateur : clic droit sur le dossier › « Copier en tant que chemin d’accès », puis colle ici.'
    : 'Dans le Finder : clic droit sur le dossier en maintenant Option › « Copier … en tant que chemin d’accès ».';
  let status = '';
  if (f.loading) status = '<p class="muted">Analyse du dossier…</p>';
  else if (f.error) {
    status = `<div class="su-alert su-bad">${esc(f.error)}
      ${f.suggestion ? `<div><button type="button" class="btn btn-sm" data-pick="${esc(f.suggestion)}">Utiliser ${esc(f.suggestion)}</button></div>` : ''}
      ${f.notGit ? `<p>Un projet doit être suivi par git pour que chaque modification de l’IA soit un commit que tu peux annuler.</p>
        <label class="su-inline"><input type="checkbox" id="su-init-git"> Créer un dépôt git dans ce dossier à l’enregistrement</label>
        <div><button type="button" class="btn btn-sm" data-act="force-form">Continuer avec ce dossier</button></div>` : ''}
    </div>`;
  }
  return `
    <section class="su-section">
      <h4>1. Le dossier du projet</h4>
      <div class="su-path-row">
        <input id="su-path" type="text" value="${esc(f.path)}" placeholder="${esc(example)}" aria-label="Chemin du dossier" spellcheck="false">
        <button type="button" class="btn" data-act="browse">Parcourir…</button>
        <button type="button" class="btn btn-primary" data-act="inspect" ${f.loading ? 'disabled' : ''}>${f.loading ? 'Analyse…' : 'Analyser'}</button>
      </div>
      <small class="muted">${howToCopy}</small>
      ${viewBrowser()}
      ${status}
    </section>`;
}

function viewProject() {
  const f = setupState.form;
  if (!f) return viewProjects();
  if (f.result) return viewProjectResult();
  const back = '<button type="button" class="btn btn-sm" data-view="projects">← Projets</button>';
  const title = f.mode === 'edit' ? `Modifier ${esc(f.entry.name)}` : 'Ajouter un projet';
  const header = `<div class="su-head"><h3>${title}</h3>${back}</div>`;
  if (f.mode === 'add' && !f.info) return header + folderStep();
  if (f.mode === 'edit' && !f.info) return header + (f.error ? `<div class="su-alert su-bad">${esc(f.error)}</div>` : '<p class="muted">Lecture du projet…</p>');
  return header + (f.mode === 'add' ? folderStep() : `<p class="muted su-path">${esc(f.path)}</p>`) + projectFormBody();
}

function projectFormBody() {
  const f = setupState.form;
  const { info } = f;
  if (!f.initial) f.initial = initialValues(info, null);
  const v = f.draft || f.initial;
  const branchOptions = [...new Set([v.branch, ...info.branches, 'main'])].filter(Boolean);
  const contextOptions = [...new Set([v.contextFile, ...info.contextFiles])];
  const deploy = (type, label, desc) => `<label class="su-radio"><input type="radio" name="su-deploy" value="${type}" ${v.deployType === type ? 'checked' : ''}><span><strong>${label}</strong><small class="muted" ${type === 'github-workflow' ? 'data-deploy-github-help' : ''}>${esc(desc)}</small></span></label>`;
  const runnerNote = info.runner === 'ancien'
    ? tip('Le script de l’outil dans ce projet est d’une version plus ancienne : il sera conservé. Utilise « Mettre à jour » dans la liste des projets pour le remplacer.')
    : '';

  return `
  <form id="su-project-form" class="su-form">
    <section class="su-section">
      <h4>2. Comment l’appeler</h4>
      <div class="su-grid">
        ${field('Nom affiché', `<input id="su-name" type="text" maxlength="80" required value="${esc(v.name)}">`)}
        ${field('Couleur', `<div class="su-color-row">
            <input id="su-color" type="color" value="${esc(v.color.length === 7 ? v.color : '#38bdf8')}">
            <button type="button" class="btn btn-sm" data-act="auto-color">Couleur auto</button>
          </div>`,
          f.mode === 'add' ? 'Attribuée automatiquement pour bien se distinguer des autres projets (leurs teintes sont ajustées si besoin).' : '')}
      </div>
      ${field('URL du projet (facultatif)', `<input id="su-url" type="url" maxlength="500" value="${esc(v.url || '')}" placeholder="https://mon-projet.exemple.org/" spellcheck="false">`,
        'Ouverte dans un nouvel onglet quand tu cliques sur le nom du projet. Sinon, l’URL de la Vitrine ou le dépôt GitHub est utilisé en repli.')}
    </section>

    <section class="su-section">
      <h4>3. Sur quelle branche travailler</h4>
      ${field('Branche de travail', `<input id="su-branch" type="text" list="su-branches" required value="${esc(v.branch)}" spellcheck="false">
        <datalist id="su-branches">${branchOptions.map((b) => `<option value="${esc(b)}">`).join('')}</datalist>`,
        `Les commits de l’IA sont faits sur cette branche, et l’outil y bascule tout seul au lancement si tu n’as rien en cours.
         Branches de ce dépôt : ${info.branches.length ? info.branches.map((b) => `<code>${esc(b)}</code>`).join(' ') : 'aucune (dépôt vide)'}.`)}
      ${tip('Prudent : crée une branche dédiée (par exemple <code>auto-improve</code>) et fusionne-la après relecture. Direct : choisis ta branche principale (<code>main</code> ou <code>master</code>).')}
    </section>

    <section class="su-section">
      <h4>4. Ce que l’IA doit savoir</h4>
      <div class="su-grid">
        ${field('Technologies', `<input id="su-stack" type="text" value="${esc(v.stack)}" placeholder="Node.js (React), PHP 8 + MySQL…">`, 'Deviné d’après tes fichiers : corrige si besoin.')}
        ${field('Fichier qui décrit le projet', `<input id="su-context" type="text" list="su-contexts" value="${esc(v.contextFile)}" spellcheck="false">
          <datalist id="su-contexts">${contextOptions.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>`, 'L’IA le lit en premier. Un README qui explique l’architecture et les commandes aide beaucoup.')}
      </div>
      ${field('Règles du projet', `<textarea id="su-rule" rows="3" maxlength="4000">${esc(v.projectRule)}</textarea>`,
        'Tout ce qu’un nouveau développeur devrait savoir : conventions, ce qu’il ne faut jamais faire, langue des textes. Exemple : « Pas de nouvelle dépendance, textes en français, toute requête SQL passe par lib/db.php. »')}
    </section>

    <section class="su-section">
      <h4>5. Comment vérifier un changement</h4>
      <p class="muted">Après chaque modification, ces vérifications doivent réussir ; sinon tout est annulé automatiquement. Plus elles sont complètes, plus tu peux faire confiance aux commits.</p>
      <div class="su-checks">
        <label class="su-inline"><input id="su-jslint" type="checkbox" ${v.jsLint ? 'checked' : ''}> Syntaxe des fichiers JavaScript modifiés (<code>node --check</code>)</label>
        <label class="su-inline"><input id="su-phplint" type="checkbox" ${v.phpLint ? 'checked' : ''}> Syntaxe des fichiers PHP modifiés (<code>php -l</code>)</label>
      </div>
      ${field('Commandes à lancer, une par ligne', `<textarea id="su-commands" rows="3" spellcheck="false" placeholder="npm test&#10;npm run lint">${esc(v.commands)}</textarea>`,
        'Lancées depuis le dossier du projet. Tes tests, ton linter, une compilation… Elles doivent se terminer seules (pas de mode « watch »).')}
    </section>

    <section class="su-section">
      <h4>6. Ce que l’IA ne doit jamais modifier</h4>
      ${field('Fichiers et dossiers protégés, un par ligne', `<textarea id="su-protected" rows="3" spellcheck="false">${esc(v.protectedPaths)}</textarea>`,
        'Chemins depuis la racine du projet. Termine par / pour un dossier entier, * remplace n’importe quels caractères. Exemples : <code>.env*</code>, <code>migrations/</code>, <code>package-lock.json</code>. Si l’IA y touche, son changement est annulé.')}
    </section>

    <section class="su-section">
      <h4>7. Déploiement <span class="muted">(facultatif)</span></h4>
      <div class="su-radios">
        ${deploy('none', 'Aucun', 'Tu publies toi-même. Le plus courant.')}
        ${deploy('github-workflow', 'GitHub Actions', window.__deployGithubHelp || 'Lance ton workflow GitHub Actions sur les commits déjà poussés.')}
        ${deploy('yunohost', 'YunoHost', 'Publie une version et met à jour l’app sur ton serveur YunoHost.')}
      </div>
      <div class="su-deploy" data-deploy="github-workflow" ${v.deployType === 'github-workflow' ? '' : 'hidden'}>
        ${field('Fichier du workflow', `<input id="su-workflow" type="text" list="su-workflows" value="${esc(v.workflow)}" placeholder="deploy.yml" spellcheck="false">
          <datalist id="su-workflows">${info.workflows.map((w) => `<option value="${esc(w)}">`).join('')}</datalist>`,
          info.workflows.length ? `Trouvés dans .github/workflows : ${info.workflows.map((w) => `<code>${esc(w)}</code>`).join(' ')}` : 'Aucun fichier dans .github/workflows pour l’instant.')}
        <div class="su-cmd-preview" id="su-workflow-preview">
          <span class="muted">Commande GitHub exécutée par le bouton :</span>
          <code id="su-workflow-cmd">gh workflow run ${esc(v.workflow || 'deploy.yml')} --ref ${esc(v.branch || 'main')}</code>
        </div>
      </div>
      <div class="su-deploy" data-deploy="yunohost" ${v.deployType === 'yunohost' ? '' : 'hidden'}>
        <div class="su-grid">
          ${field('Dépôt GitHub de l’app', `<input id="su-gh-repo" type="text" value="${esc(v.githubRepo)}" placeholder="proprietaire/mon-app" spellcheck="false">`,
            'Format <code>propriétaire/nom</code>, pré-rempli depuis le dépôt git local. Le paquet YunoHost en est déduit automatiquement.')}
          ${field('Hôte SSH du serveur', `<div class="su-path-row">
              <input id="su-ynh-host" type="text" value="${esc(v.ynhSshHost)}" placeholder="yunohost" spellcheck="false">
              <button type="button" class="btn btn-sm" data-act="test-ssh">Tester SSH</button>
            </div>`,
            'Pré-rempli depuis tes projets existants (ou le défaut dans Paramètres).')}
        </div>
        ${field('Dossier local du paquet YunoHost (*_ynh)', `<input id="su-ynh-path" type="text" value="${esc(v.ynhPath)}" placeholder="${esc(info.suggestions?.ynhPathCandidate || (setupState.data.platform === 'win32' ? 'C:\\Users\\toi\\Documents\\web\\monapp_ynh' : '~/code/monapp_ynh'))}" spellcheck="false">`,
          info.suggestions?.ynhPath ? 'Dossier voisin détecté automatiquement.' : 'Chemin local vers le dépôt git contenant <code>manifest.toml</code>.')}
        <div id="su-ynh-summary" class="su-ynh-summary">${formatYnhDeductionSummary(v, info)}</div>
        <details class="su-faq">
          <summary>Options avancées YunoHost (auto-déduites)</summary>
          <div class="su-grid">
            ${field('URL du paquet sur GitHub', `<input id="su-ynh-url" type="text" value="${esc(v.ynhRepoUrl)}" placeholder="https://github.com/toi/monapp_ynh" spellcheck="false">`,
              'Déduite du dépôt principal + suffixe configuré dans Paramètres. Modifie seulement si elle diffère.')}
            ${field('Nom de l’app YunoHost', `<input id="su-ynh-app" type="text" value="${esc(v.ynhAppName)}" placeholder="monapp">`,
              'Identifiant de l’app sur le serveur (<code>yunohost app upgrade &lt;nom&gt;</code>).')}
            ${field('Branche du paquet *_ynh', `<input id="su-ynh-branch" type="text" value="${esc(v.ynhBranch)}" placeholder="main" spellcheck="false">`,
              'Branche sur laquelle pousser <code>manifest.toml</code> (par défaut <code>main</code>).')}
          </div>
        </details>
        <div id="su-ssh-result" role="status">${renderSshTestResult(f.sshTest)}</div>
        ${yunohostSshGuide()}
      </div>
      <div class="su-deploy-common" id="su-deploy-common" ${v.deployType === 'none' ? 'hidden' : ''}>
        <label class="su-inline"><input id="su-deploy-button" type="checkbox" ${v.deployButton !== false ? 'checked' : ''}> Afficher le bouton « Déployer en prod » directement sur la ligne du projet</label>
        <small class="muted">Si décoché, le bouton reste accessible dans « Détails » du projet.</small>
      </div>
    </section>

    <section class="su-section">
      <label class="su-inline"><input id="su-commit" type="checkbox" checked>
        Commiter les fichiers de l’outil dans le projet (dossier <code>scripts/auto-improve</code> et <code>.gitignore</code>)</label>
      <small class="muted">Recommandé : un cycle refuse de démarrer tant qu’il reste des modifications non commitées. Tes autres fichiers ne sont pas inclus.</small>
      ${runnerNote}
    </section>

    <div id="su-form-error" class="su-alert su-bad" role="alert" ${f.saveError ? '' : 'hidden'}>${esc(f.saveError || '')}</div>
    <div class="su-actions">
      <button type="submit" class="btn btn-primary" ${setupState.busy ? 'disabled' : ''}>${setupState.busy ? 'Enregistrement…' : (f.mode === 'edit' ? 'Enregistrer' : 'Ajouter le projet')}</button>
      <button type="button" class="btn" data-view="projects">Annuler</button>
    </div>
  </form>`;
}

function readProjectForm() {
  const val = (id) => $(id)?.value ?? '';
  const lines = (id) => val(id).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const deployType = setupBody.querySelector('input[name="su-deploy"]:checked')?.value || 'none';
  const current = {
    name: val('su-name').trim(), color: val('su-color'), branch: val('su-branch').trim(),
    url: val('su-url').trim(),
    stack: val('su-stack').trim(), contextFile: val('su-context').trim(), projectRule: val('su-rule').trim(),
    jsLint: $('su-jslint').checked, phpLint: $('su-phplint').checked,
    commands: lines('su-commands').join('\n'), protectedPaths: lines('su-protected').join('\n'),
    deployType,
  };
  const entry = { name: current.name, color: current.color, branch: current.branch, url: current.url, deployType };
  if (deployType !== 'none') entry.deployButton = Boolean($('su-deploy-button')?.checked ?? true);
  if (deployType === 'github-workflow') entry.workflow = val('su-workflow').trim();
  if (deployType === 'yunohost') {
    Object.assign(entry, {
      ynhAppName: val('su-ynh-app').trim(), ynhPath: val('su-ynh-path').trim(), ynhSshHost: val('su-ynh-host').trim(),
      ynhRepoUrl: val('su-ynh-url').trim(), githubRepo: val('su-gh-repo').trim(), ynhBranch: val('su-ynh-branch').trim(),
    });
  }
  // Seuls les réglages modifiés sont envoyés : un config.json écrit à la main garde ses particularités.
  const init = setupState.form.initial;
  const isNew = !setupState.form.info?.config;
  const changed = (k) => isNew || current[k] !== init[k];
  const config = {};
  for (const k of ['stack', 'contextFile', 'projectRule']) if (changed(k)) config[k] = current[k];
  if (changed('jsLint') || changed('phpLint') || changed('commands')) {
    config.checks = { jsLint: current.jsLint, phpLint: current.phpLint, commands: lines('su-commands') };
  }
  if (changed('protectedPaths')) config.protectedPaths = lines('su-protected');
  return { entry, config };
}

async function saveProjectForm() {
  const f = setupState.form;
  const { entry, config } = readProjectForm();
  if (!entry.name || !entry.branch) {
    f.saveError = 'Le nom et la branche sont obligatoires.';
    renderSetup();
    return;
  }
  setupState.busy = true;
  f.saveError = '';
  renderSetup();
  const res = await postJson('/api/setup/project', {
    mode: f.mode, id: f.id, path: f.path, entry, config,
    commit: $('su-commit')?.checked ?? true,
    initGit: Boolean(f.initGit),
    autoColor: f.mode === 'add' && Boolean(f.colorAuto),
  });
  setupState.busy = false;
  if (!res.ok) {
    // Les valeurs saisies sont gardées : on les réinjecte avant de réafficher.
    f.draft = flattenForm();
    f.saveError = res.data.error || 'Enregistrement impossible.';
    renderSetup();
    return;
  }
  f.result = res.data;
  await loadSetup();
  renderSetup();
  if (typeof refreshStatus === 'function') refreshStatus();
}

/** Valeurs actuelles du formulaire, au format de initialValues. */
function flattenForm() {
  const val = (id) => $(id)?.value ?? '';
  return {
    name: val('su-name'), color: val('su-color'), branch: val('su-branch'), url: val('su-url'), stack: val('su-stack'), contextFile: val('su-context'),
    projectRule: val('su-rule'), jsLint: $('su-jslint')?.checked, phpLint: $('su-phplint')?.checked, commands: val('su-commands'),
    protectedPaths: val('su-protected'),
    deployType: setupBody.querySelector('input[name="su-deploy"]:checked')?.value || 'none',
    deployButton: $('su-deploy-button')?.checked ?? true,
    workflow: val('su-workflow'), ynhAppName: val('su-ynh-app'), ynhPath: val('su-ynh-path'), ynhSshHost: val('su-ynh-host'),
    ynhRepoUrl: val('su-ynh-url'), githubRepo: val('su-gh-repo'), ynhBranch: val('su-ynh-branch'),
  };
}

function viewProjectResult() {
  const { result, mode } = setupState.form;
  const p = result.project;
  const files = result.files.map(([file, status]) => `<li><code>${esc(file)}</code> <span class="muted">${esc(status)}</span></li>`).join('');
  let commit = '';
  if (result.commit?.ok && result.commit.committed) commit = '<div class="su-alert su-ok">Fichiers commités dans le projet.</div>';
  else if (result.commit?.ok) commit = '<div class="su-alert su-ok">Rien de nouveau à commiter.</div>';
  else if (result.commit) commit = `<div class="su-alert su-warn">Commit non effectué : ${esc(result.commit.error)}<br><small>Tu peux aussi utiliser le bouton « Commiter » sur la ligne du projet.</small></div>`;
  else commit = '<div class="su-alert su-warn">Pense à commiter <code>scripts/auto-improve</code> et <code>.gitignore</code> avant le premier cycle.</div>';
  return `
    <div class="su-head"><h3>${mode === 'edit' ? 'Réglages enregistrés' : `${esc(p.name)} est ajouté`}</h3></div>
    ${(result.warnings || []).map((w) => `<div class="su-alert su-ok">${esc(w)}</div>`).join('')}
    ${commit}
    <details><summary>Fichiers du projet</summary><ul class="su-files">${files}</ul></details>
    <h4>Et maintenant ?</h4>
    <ol class="su-next">
      <li>Ferme cette fenêtre : ${esc(p.name)} apparaît dans « Sur quels projets ? ».</li>
      <li>Choisis une IA, garde <strong>1 passe</strong> et active <strong>Simulation</strong> (dans « Réglages détaillés ») pour voir quel sous-agent serait exécuté.</li>
      <li>Relance sans simulation. Le résultat s’affiche en direct à droite ; chaque réussite est un commit sur <code>${esc(p.branch)}</code>, à relire puis pousser avec « Pousser ».</li>
      <li>Le catalogue des sous-agents (« Détails › Sous-agents ») est générique : adapte-le à ton projet quand tu veux.</li>
    </ol>
    <div class="su-actions">
      <button type="button" class="btn btn-primary" data-act="close">Fermer et lancer</button>
      <button type="button" class="btn" data-view="projects">Retour aux projets</button>
      ${mode === 'add' ? '<button type="button" class="btn" data-act="add">Ajouter un autre projet</button>' : ''}
    </div>`;
}

/* ---------- 4. Clés et réglages ---------- */

function viewEnv() {
  const e = setupState.data.env.values;
  const secret = (key, label, help) => {
    const s = e[key] || {};
    return `<div class="su-field">
      <span class="su-label">${label} ${s.set ? `<span class="su-ok-text">définie (${esc(s.hint)})</span>` : '<span class="muted">non définie</span>'}</span>
      <div class="su-path-row">
        <input type="password" data-env="${key}" autocomplete="off" spellcheck="false" placeholder="${s.set ? 'Laisser vide pour garder la clé actuelle' : 'Coller la clé ici'}">
        ${s.set ? `<label class="su-inline"><input type="checkbox" data-env-clear="${key}"> Effacer</label>` : ''}
      </div>
      <small class="muted">${help}</small></div>`;
  };
  return `
    <div class="su-head"><h3>Clés et réglages</h3></div>
    <p>Rien n’est obligatoire ici. <strong>Sans clé, chaque IA utilise la connexion de son outil</strong> (ton abonnement Claude, ChatGPT, Google ou Grok), et c’est le plus simple.
      Ces réglages sont enregistrés dans le fichier <code>.env</code> du dossier de l’outil, qui reste sur ton ordinateur : il n’est jamais commité ni envoyé.</p>
    <form id="su-env-form" class="su-form">
      <section class="su-section">
        <h4>Clés d’API</h4>
        ${secret('ANTHROPIC_API_KEY', 'Clé Anthropic (Claude)', 'Seulement si tu préfères payer à l’usage sur console.anthropic.com plutôt que ton abonnement. L’affichage des quotas d’abonnement Claude n’a alors plus de sens.')}
        ${secret('OPENAI_API_KEY', 'Clé OpenAI (Codex / ChatGPT)', 'Même principe, sur platform.openai.com.')}
        ${secret('XAI_API_KEY', 'Clé xAI (Grok)', 'Même principe, sur console.x.ai. Avec elle, « grok login » n’est pas nécessaire.')}
        ${secret('GH_TOKEN', 'Jeton GitHub', 'Remplace « gh auth login ». Jeton créé sur github.com › Settings › Developer settings, avec les droits repo et workflow.')}
      </section>
      <section class="su-section">
        <h4>Serveur</h4>
        <div class="su-grid">
          ${field('Port', `<input type="number" min="1024" max="65535" data-env="PORT" value="${esc(e.PORT?.value || '')}" placeholder="4100">`, `Actuellement ${esc(setupState.data.port)}. À changer seulement si 4100 est déjà pris ; redémarrage nécessaire.`)}
          <label class="su-inline su-field"><input type="checkbox" data-env-flag="AIM_NO_OPEN" ${e.AIM_NO_OPEN?.value === '1' ? 'checked' : ''}> Ne pas ouvrir le navigateur au démarrage</label>
        </div>
      </section>
      <div id="su-env-feedback" role="status"></div>
      <div class="su-actions"><button type="submit" class="btn btn-primary">Enregistrer</button></div>
    </form>`;
}

async function saveEnvForm() {
  const values = {};
  setupBody.querySelectorAll('[data-env]').forEach((input) => {
    const key = input.dataset.env;
    const v = input.value.trim();
    if (input.type === 'password') { if (v) values[key] = v; } else values[key] = v;
  });
  setupBody.querySelectorAll('[data-env-clear]').forEach((c) => { if (c.checked) values[c.dataset.envClear] = ''; });
  setupBody.querySelectorAll('[data-env-flag]').forEach((c) => { values[c.dataset.envFlag] = c.checked ? '1' : ''; });
  const submit = setupBody.querySelector('#su-env-form [type="submit"]');
  if (submit?.disabled) return;
  const res = await withButtonLoading(submit, 'Enregistrement…', () => postJson('/api/setup/env', { values }));
  const fb = $('su-env-feedback');
  if (!res.ok) {
    fb.innerHTML = `<div class="su-alert su-bad">${esc(res.data.error || 'Enregistrement impossible.')}</div>`;
    return;
  }
  setupState.data.env = res.data.env;
  renderSetup();
  $('su-env-feedback').innerHTML = res.data.restartNeeded
    ? '<div class="su-alert su-warn">Enregistré. Le nouveau port sera utilisé au prochain démarrage de l’outil.</div>'
    : '<div class="su-alert su-ok">Enregistré. Les clés servent dès le prochain cycle.</div>';
  loadSetup(true).then(renderSetupBadge);
}

/* ---------- 5. Comment ça marche ---------- */

function viewHelp() {
  const qa = (q, a) => `<details class="su-faq"><summary>${q}</summary><div>${a}</div></details>`;
  return `
    <h3>Comment ça marche</h3>
    <h4>À quoi ça sert (et à quoi ça ne sert pas)</h4>
    <p>Auto-Improve Master n’est <strong>pas destiné au développement actif de nouvelles fonctionnalités</strong> (qui ne doit pas passer par cet outil).
      Il sert uniquement à la <strong>maintenance en arrière-plan</strong>, lorsque tu as été occupé ailleurs et qu’il te reste des tokens :
      cela évite la perte de tokens, permet de les réinvestir dans tes projets et de les améliorer passivement sur des tâches simples.</p>
    <h4>Le principe</h4>
    <p>Chaque projet a un <strong>catalogue de sous-agents</strong> (sécurité, bugs, performance, tests, documentation…).
      Une <strong>passe</strong> = l’IA choisie appelle le sous-agent suivant du catalogue, avec une consigne simple : corriger <em>un</em> problème réel et vérifié, avec le minimum de changements.</p>
    <ol class="su-next">
      <li>L’outil vérifie que le projet est propre (rien de non commité) et sur sa branche de travail.</li>
      <li>L’IA lit le projet et propose une correction.</li>
      <li>L’outil contrôle : taille limitée, aucun fichier protégé touché, tes vérifications au vert.</li>
      <li>Tout est bon : un commit local. Sinon : retour arrière complet, et le correctif est gardé dans « Correctifs refusés » pour que tu puisses le relire.</li>
    </ol>
    <p>Les problèmes trop gros pour être corrigés seuls deviennent des <strong>issues GitHub</strong> (label <code>source:auto-improve</code>), que l’option « Corriger les issues » traite aux cycles suivants.
      <strong>Rien n’est poussé sur GitHub sans ton clic sur « Pousser ».</strong></p>

    <h4>L’écran de lancement</h4>
    ${qa('Entretien, Cure ou Issues ?', '<strong>Entretien</strong> pour tous les jours : un petit défaut à la fois. <strong>Cure</strong> pour remettre un projet à niveau : audit complet, corrections des défauts les plus graves, tests renforcés et bilan ; elle consomme bien plus de tokens. <strong>Issues</strong> pour corriger les problèmes déjà repérés par l’outil.')}
    ${qa('Ce qui va se passer', 'Le panneau de droite montre le programme avant de lancer. Une ligne qui se divise signale des travaux menés en parallèle. Clique sur une étape pour en savoir plus. Pendant un cycle, il devient le suivi en direct.')}
    ${qa('Ce qui protège ton code', 'La liste des garde-fous et leur état. Clique sur l’un d’eux pour le régler.')}
    ${qa('Rechercher (Ctrl K)', 'Trouve une action, un projet ou un réglage, avec son explication. Pratique quand tu ne sais plus où se trouve une fonction.')}
    ${qa('Bilan de la Cure', 'Menu <strong>Actions</strong> du projet, « Bilan de la Cure » : ce qui est corrigé, prouvé, et ce qui reste à traiter.')}

    <h4>Les réglages du cycle</h4>
    ${qa('Simulation', 'Affiche le sous-agent qui serait exécuté, sans lancer l’IA ni modifier quoi que ce soit. Idéal pour un premier essai.')}
    ${qa('Passes d’amélioration', 'Nombre de sous-agents du catalogue exécutés par projet. Commence par 1 pour voir le résultat.')}
    ${qa('Corriger les issues / Analyser les PR', 'Corrige les issues GitHub marquées <code>source:auto-improve</code> (dont tes « Idées »), et relit les pull requests ouvertes. Nécessite gh connecté.')}
    ${qa('Contre-expertise', 'Une deuxième IA relit le changement avant le commit (Codex fonctionne très bien comme relecteur). Si elle le refuse, l’auteur reprend une fois son travail avec ses remarques ; sinon rien n’est commité. Si le relecteur ne répond pas, le changement est validé par tes seules vérifications, sauf en zone sensible. Plus sûr, mais consomme deux fois plus.')}
    ${qa('Pilote par quota', 'Surveille les quotas de tes abonnements : remplace une IA épuisée, et propose d’utiliser un quota qui va être remis à zéro.')}
    ${qa('Durée du cycle', 'Un nombre de passes fixe, ou des tours successifs jusqu’à une heure donnée ou jusqu’à épuisement d’un quota.')}
    ${qa('Idée', 'Le bouton « Idée » sur un projet crée une issue GitHub que l’IA traitera au prochain cycle « Corriger les issues ».')}

    <h4>En cas de souci</h4>
    ${qa('« La commande claude (ou codex, agy, grok) est introuvable »', 'L’outil n’est pas installé, ou l’a été après le démarrage de l’outil : relance l’outil. Vérifie dans <a href="#" data-view="prereq">Prérequis</a>.')}
    ${qa('« Des modifications non commitées existent »', 'Le projet doit être propre avant un passage, pour que chaque changement de l’IA soit isolé. Utilise « Commiter » sur la ligne du projet, ou range tes modifications (git stash).')}
    ${qa('« Branche active X au lieu de Y »', 'Le projet est sur une autre branche que sa branche de travail, avec des modifications en cours : l’outil ne bascule pas tout seul dans ce cas. Commite ou range tes modifications, ou change la branche de travail dans <a href="#" data-view="projects">Projets › Modifier</a>.')}
    ${qa('« Claude Code n’a pas encore approuvé ce dossier » / « Ignoring … permissions.allow entries »', 'Claude Code ne charge les réglages d’un projet (<code>.claude/settings.json</code>) que dans un dossier approuvé. Dans un terminal : <code>cd</code> vers le dossier du projet, lance <code>claude</code>, accepte « faire confiance à ce dossier », puis <code>/exit</code>. À faire une fois par projet.')}
    ${qa('« Quota épuisé » / « You’ve hit your 5-hour limit »', 'Le moteur n’a plus de quota. L’outil arrête alors ses passes au lieu de les faire échouer une à une : elles sont marquées « quota épuisé », la tâche n’est pas comptée comme un échec et sera reprise au prochain cycle, une fois le quota revenu (ou avec un autre moteur via le Pilote par quota).')}
    ${qa('« run.mjs du projet trop ancien »', 'Le script de l’outil dans le projet date d’une version précédente. <a href="#" data-view="projects">Projets</a> › « Mettre à jour ».')}
    ${qa('« Verrouillé (run.lock) »', 'Un passage précédent a été interrompu brutalement. Vérifie qu’aucun cycle ne tourne, puis « Déverrouiller ».')}
    ${qa('« GitHub injoignable »', 'gh n’est pas installé ou pas connecté, ou le projet n’a pas de dépôt GitHub (remote origin). Les passes du catalogue fonctionnent quand même.')}
    ${qa('« Connexion SSH impossible » / déploiement YunoHost', 'Le déploiement YunoHost lance <code>ssh -o BatchMode=yes</code> puis <code>sudo -n /usr/bin/yunohost app upgrade</code> : aucune fenêtre de mot de passe ne peut s’ouvrir. Il faut une clé SSH sans phrase secrète (ou chargée dans ssh-agent), un alias dans <code>~/.ssh/config</code> (ex. <code>yunohost</code>) et les droits <code>sudo NOPASSWD</code> pour <code>/usr/bin/yunohost</code>. Le guide pas à pas et le bouton « Tester SSH » sont dans <a href="#" data-view="projects">Projets › Modifier › Déploiement YunoHost</a>.')}
    ${qa('Rien n’est commité, « rien à faire »', 'Normal de temps en temps : le sous-agent n’a rien trouvé de sûr à corriger sur cet axe. La passe suivante appellera un autre sous-agent.')}
    ${qa('Je veux annuler ce que l’IA a fait', 'Chaque réussite est un commit séparé : <code>git revert &lt;commit&gt;</code>, ou <code>git reset --hard origin/&lt;branche&gt;</code> tant que rien n’est poussé.')}

    <h4>Pour aller plus loin</h4>
    <p class="muted">Le catalogue des sous-agents est dans <code>scripts/auto-improve/tasks.json</code> de chaque projet : gère-les directement depuis « Détails › Sous-agents ». Le guide complet est dans le README du dépôt de l’outil.</p>`;
}

/* ---------- Événements ---------- */

function openAddProject() {
  if (!setupModal.open) setupModal.showModal();
  if (!setupState.data) {
    setupState.view = 'projects';
    renderSetup();
    loadSetup().then(() => {
      startProjectForm('add');
    });
    return;
  }
  startProjectForm('add');
}

setupButton.addEventListener('click', () => openSetup());
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-open-add-project]')) { openAddProject(); return; }
  const opener = e.target.closest('[data-open-setup]');
  if (opener) openSetup(opener.dataset.openSetup);
});
setupModal.querySelector('[data-close]').addEventListener('click', () => setupModal.close());
setupModal.addEventListener('close', () => { if (typeof refreshStatus === 'function') refreshStatus(); });

setupNav.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (btn) goSetup(btn.dataset.view);
});

setupBody.addEventListener('click', async (e) => {
  const view = e.target.closest('[data-view]');
  if (view) { e.preventDefault(); goSetup(view.dataset.view); return; }

  const copy = e.target.closest('[data-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(copy.dataset.copy); copy.textContent = 'Copié'; } catch { copy.textContent = 'Sélectionne et copie'; }
    setTimeout(() => { copy.textContent = 'Copier'; }, 1500);
    return;
  }

  const browse = e.target.closest('[data-browse]');
  if (browse) {
    const entry = setupState.browse?.entries?.find((x) => x.path === browse.dataset.browse);
    // Un dépôt git se choisit d'un clic ; un autre dossier s'ouvre.
    if (entry?.isGit) { setupState.browse = null; inspectPath(entry.path); } else browseTo(browse.dataset.browse, browse.hasAttribute('data-drives'));
    return;
  }
  if (e.target.closest('[data-browse-home]')) { browseTo(''); return; }
  if (e.target.closest('[data-browse-close]')) { setupState.browse = null; renderSetup(); return; }
  const pick = e.target.closest('[data-pick]');
  if (pick) { setupState.browse = null; inspectPath(pick.dataset.pick); return; }

  const btn = e.target.closest('[data-act]');
  const act = btn?.dataset.act;
  if (!act || btn.disabled) return;
  const row = e.target.closest('[data-id]');
  const project = row && setupState.data.projects.find((p) => p.id === row.dataset.id);

  if (act === 'recheck') {
    e.target.disabled = true;
    e.target.textContent = 'Vérification…';
    await loadSetup(true);
    renderSetup();
  } else if (act === 'add') startProjectForm('add');
  else if (act === 'edit' && project) startProjectForm('edit', project);
  else if (act === 'remove' && project) {
    if (!window.confirm(`Retirer ${project.name} de la liste ?\n\nSes fichiers ne sont pas modifiés ; tu pourras l’ajouter à nouveau.`)) return;
    await withButtonLoading(btn, 'Retrait…', async () => {
      const res = await postJson('/api/setup/project/remove', { id: project.id });
      if (!res.ok) window.alert(res.data.error || 'Impossible de retirer le projet.');
      await loadSetup();
      renderSetup();
    });
  } else if (act === 'runner' && project) {
    const commit = window.confirm(`Mettre à jour le script de l’outil dans ${project.name} ?\n\nOK : mettre à jour et commiter ce fichier.\nAnnuler : ne rien faire.`);
    if (!commit) return;
    await withButtonLoading(btn, 'Mise à jour…', async () => {
      const res = await postJson('/api/setup/project/runner', { id: project.id, commit: true });
      if (!res.ok) window.alert(res.data.error || 'Mise à jour impossible.');
      else if (res.data.commit && !res.data.commit.ok) window.alert(`Mis à jour, mais pas commité : ${res.data.commit.error}`);
      await loadSetup();
      renderSetup();
    });
  } else if (act === 'spread-colors') {
    await withButtonLoading(btn, 'Répartition…', async () => {
      const res = await postJson('/api/setup/projects/colors', {});
      if (!res.ok) window.alert(res.data.error || 'Répartition des couleurs impossible.');
      await loadSetup();
      renderSetup();
      if (typeof refreshStatus === 'function') refreshStatus();
    });
  } else if (act === 'auto-color') {
    const colorInput = $('su-color');
    if (colorInput) {
      colorInput.value = pickDistinctColor(otherProjectColors(setupState.form?.id));
      if (setupState.form) setupState.form.colorAuto = true;
    }
  } else if (act === 'runners-all') {
    const outdated = outdatedProjects();
    if (outdated.length < 2) return;
    const names = outdated.map((p) => `• ${p.name}`).join('\n');
    const commit = window.confirm(`Mettre à jour le script de l’outil dans ces ${outdated.length} projets ?\n\n${names}\n\nOK : mettre à jour et commiter ces fichiers.\nAnnuler : ne rien faire.`);
    if (!commit) return;
    await withButtonLoading(btn, 'Mise à jour…', async () => {
      const issues = [];
      for (const p of outdated) {
        const res = await postJson('/api/setup/project/runner', { id: p.id, commit: true });
        if (!res.ok) issues.push(`${p.name} : ${res.data.error || 'Mise à jour impossible.'}`);
        else if (res.data.commit && !res.data.commit.ok) issues.push(`${p.name} : mis à jour, mais pas commité (${res.data.commit.error})`);
      }
      if (issues.length) window.alert(`Mise à jour terminée avec des remarques :\n\n${issues.join('\n')}`);
      await loadSetup();
      renderSetup();
    });
  } else if (act === 'browse') {
    const typed = $('su-path')?.value.trim();
    browseTo(typed || setupState.form?.path || '');
  } else if (act === 'inspect') {
    const typed = $('su-path')?.value.trim();
    if (typed) inspectPath(typed);
    else $('su-path')?.focus();
  } else if (act === 'force-form') {
    setupState.form.forced = true;
    setupState.form.initGit = $('su-init-git')?.checked;
    if (!setupState.form.initGit) {
      window.alert('Coche « Créer un dépôt git dans ce dossier » pour continuer : l’outil a besoin de git.');
      setupState.form.forced = false;
      return;
    }
    setupState.form.error = '';
    setupState.form.info = setupState.form.pendingInfo;
    setupState.form.initial = initialValues(setupState.form.info, null);
    renderSetup();
  } else if (act === 'test-ssh') {
    const host = $('su-ynh-host')?.value.trim() || '';
    await withButtonLoading(btn, 'Test…', async () => {
      const res = await postJson('/api/setup/test-ssh', { host });
      setupState.form.sshTest = res.ok ? res.data : { ok: false, message: res.data.error || 'Test SSH impossible.' };
      const box = $('su-ssh-result');
      if (box) box.innerHTML = renderSshTestResult(setupState.form.sshTest);
    });
  } else if (act === 'close') setupModal.close();
});

setupBody.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'su-path') { e.preventDefault(); const v = e.target.value.trim(); if (v) inspectPath(v); }
});

setupBody.addEventListener('input', (e) => {
  if (e.target.id === 'su-color' && setupState.form) setupState.form.colorAuto = false;
  if (e.target.id === 'su-ynh-url' && setupState.form) setupState.form.ynhUrlManual = true;
  if (['su-gh-repo', 'su-ynh-url', 'su-ynh-app', 'su-ynh-branch'].includes(e.target.id)) {
    const suffix = String(window.__yunohostRepoSuffix || setupState.form?.info?.suggestions?.ynhSuffix || '_ynh').trim() || '_ynh';
    const ghRepo = ($('su-gh-repo')?.value || '').trim();
    const urlInput = $('su-ynh-url');
    if (e.target.id === 'su-gh-repo' && urlInput && !setupState.form?.ynhUrlManual) {
      urlInput.value = ghRepo ? `https://github.com/${ghRepo}${suffix}` : '';
    }
    const summary = $('su-ynh-summary');
    if (summary) {
      summary.innerHTML = formatYnhDeductionSummary({
        githubRepo: ghRepo,
        ynhRepoUrl: urlInput?.value || '',
        ynhAppName: $('su-ynh-app')?.value || '',
        ynhBranch: $('su-ynh-branch')?.value || '',
      }, setupState.form?.info);
    }
  }
  if (e.target.id === 'su-workflow' || e.target.id === 'su-branch') {
    const cmd = $('su-workflow-cmd');
    if (cmd) {
      const wf = ($('su-workflow')?.value || '').trim() || 'deploy.yml';
      const br = ($('su-branch')?.value || '').trim() || 'main';
      cmd.textContent = `gh workflow run ${wf} --ref ${br}`;
    }
  }
});

setupBody.addEventListener('change', (e) => {
  if (e.target.name === 'su-deploy') {
    setupBody.querySelectorAll('[data-deploy]').forEach((el) => { el.hidden = el.dataset.deploy !== e.target.value; });
    const common = $('su-deploy-common');
    if (common) common.hidden = e.target.value === 'none';
  }
});

setupBody.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'su-project-form') saveProjectForm();
  else if (e.target.id === 'su-env-form') saveEnvForm();
});

/* Premier lancement : sans projet, l'assistant s'ouvre tout seul. */
Promise.all([loadSetup(), window.participationAnswered]).then(([data]) => {
  if (!data.error && data.projects.length === 0 && !data.projectsError) openSetup('welcome');
});
