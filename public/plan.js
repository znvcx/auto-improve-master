/* Le programme : ce qui va se passer si on lance maintenant, étape par étape, et ce qui protège le code.
 * Dessiné comme un graphe Git : une ligne par travail mené en parallèle. Chargé après app.js, dont il reprend les outils. */

const planEl = $('plan');
const runPanel = $('run-panel');
let planSettings = {};
let planHtml = '';

/* ---------- Rail ---------- */

/** Rail d'une étape. `lanes` : nombre de travaux menés en même temps, qui partent de la ligne principale et y reviennent. */
function railHtml(lanes = 1) {
  const n = Math.max(1, Math.min(6, Number(lanes) || 1));
  if (n === 1) return '<span class="rail" aria-hidden="true"><i class="rail-dot"></i></span>';
  const x = (k) => 9 + k * 13;
  const paths = Array.from({ length: n }, (_, k) => (k === 0
    ? 'M9 0V100'
    : `M9 0C9 14 ${x(k)} 14 ${x(k)} 30V70C${x(k)} 86 9 86 9 100`));
  return `<span class="rail is-forked" aria-hidden="true"><svg viewBox="0 0 ${x(n - 1) + 9} 100" width="${x(n - 1) + 9}" preserveAspectRatio="none"><path d="${paths.join('')}"/></svg>${paths.map((_, k) => `<i class="rail-dot" style="left:${x(k)}px"></i>`).join('')}</span>`;
}

/* ---------- Contenu du programme ---------- */

// Aussi utilisé par mindmap.js et vitrine.js, chargés après.
const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const planOn = (key) => planSettings[key] !== false;

const PROOF_STAGE = {
  off: null,
  souple: ['Preuve par le test', 'AIM retire la correction, relance le test et vérifie qu’il échoue. Puis il la remet.', 'Pour un bug, une faille ou une lenteur, un test qui échoue sans la correction est réclamé. S’il reste impossible à écrire, la correction est acceptée et le commit le dit.'],
  stricte: ['Preuve par le test', 'AIM retire la correction, relance le test et vérifie qu’il échoue. Sans cette preuve, pas de commit.', 'Le mode strict s’applique aux bugs, aux failles et aux lenteurs.'],
};

function commitStages() {
  const stages = [];
  const proof = PROOF_STAGE[planSettings['behavior.preuve'] ?? 'souple'];
  if (proof) stages.push({ title: proof[0], text: proof[1], more: proof[2] });
  if (reviewInput.checked && !reviewInput.disabled) {
    stages.push({ title: 'Contre-expertise', text: 'Une seconde IA relit le changement et peut le refuser. L’auteur a droit à une reprise.' });
  }
  stages.push({ title: 'Commit sur ton PC', text: 'Un commit par correction, facile à relire ou à annuler. Rien ne part sur GitHub sans ton accord.' });
  return stages;
}

function planEntretien(projects) {
  const loop = untilTypeInput.value !== 'count' && !dryRunInput.checked;
  const passes = Number(catalogInput.value) || 0;
  const next = projects.length === 1 ? projects[0].nextTask?.title : '';
  const stages = [];
  if (loop || passes > 0 || projects.some((p) => perProjectOverrides[p.id]?.catalogIterations > 0)) {
    if (planOn('features.controleAvantPasse')) {
      stages.push({ title: 'Contrôle de départ', text: 'Tes vérifications tournent avant l’IA. Si elles échouent déjà, la passe commence par les réparer.', more: 'Une seule fois par version du code : si rien n’a changé, le résultat précédent est repris.' });
    }
    stages.push({
      title: loop ? 'Une passe après l’autre' : plural(passes, 'passe d’amélioration', 'passes d’amélioration'),
      text: next ? `Un sous-agent spécialisé cherche un défaut et le corrige. Le prochain : ${next}.` : 'Un sous-agent spécialisé cherche un défaut et le corrige : sécurité, bugs, performance, tests…',
      more: 'Les sous-agents passent chacun leur tour. Leur liste se consulte et se complète dans le menu Actions du projet, « Sous-agents ».',
    }, ...commitStages());
  }
  if (runIssuesInput.checked) stages.push({ title: 'Issues ouvertes par AIM', text: `La plus ancienne d’abord, ${plural(Number(maxIssuesInput.value) || 1, 'issue')} au plus par projet.` });
  if (runPrsInput.checked) stages.push({ title: 'Pull requests', text: 'Une IA relit les PR ouvertes et donne son verdict. Rien n’est modifié ni fusionné.' });
  return stages;
}

function planCure(projects) {
  const agents = Number(planSettings['behavior.essaimAgents']) || 1;
  const max = Number(cureInput.value) || 1;
  const demo = projects.filter((p) => p.hasTrial);
  const trialOn = planOn('features.epreuve');
  const without = trialOn && demo.length === 0;
  const trialText = !trialOn
    ? 'Désactivée dans les Paramètres.'
    : without
      ? 'Sautée : aucun projet coché n’a de démonstration locale réglée.'
      : `AIM ouvre ${demo.length === projects.length ? 'l’application' : demo.map((p) => p.name).join(', ')} dans un navigateur, la parcourt et l’attaque comme le ferait un pirate.`;
  const trialMore = without
    ? 'Pour l’activer, règle la démonstration du projet dans la Vitrine (Menu, Vitrine, Projets) ou ajoute « epreuve » à son config.json. Utilise des données fictives.'
    : 'Valeurs piégées dans les champs, requêtes hostiles, pages lentes, erreurs JavaScript. Seule une adresse de ton ordinateur est acceptée.';
  const contest = planOn('features.tournoi') && agents > 1 && allowedPools.length > 1;
  const known = cureResumeInput.checked ? projects.filter((p) => p.openFindings > 0) : [];
  const resume = known.length > 0;
  const partial = resume && known.length < projects.length;
  const found = known.reduce((n, p) => n + p.openFindings, 0);
  const opening = resume && !partial ? [
    { title: 'Audit complet', skipped: true, text: `Sauté : ${plural(found, 'défaut déjà trouvé', 'défauts déjà trouvés')} à corriger.`, more: 'Pour chercher de nouveaux défauts, décoche « Reprendre les défauts déjà trouvés » dans les Réglages détaillés.' },
  ] : [
    { title: 'Épreuve du réel', text: trialText, more: trialOn ? trialMore : '', skipped: !trialOn || without },
    ...(partial ? [{ title: 'Reprise', text: `Sans nouvel audit pour ${known.map((p) => p.name).join(', ')} : ${plural(found, 'défaut déjà trouvé', 'défauts déjà trouvés')} à corriger.` }] : []),
    { title: 'Audit complet', lanes: 4, text: 'Quatre auditeurs lisent tout le projet en parallèle : sécurité, bugs, données, performance.', more: 'Un contre-enquêteur essaie ensuite de réfuter chaque constat : ce qui ne tient pas est écarté. AIM glisse aussi de petits bugs dans une copie du projet pour compter ceux que tes tests attrapent.' },
  ];
  return [
    ...opening,
    { title: `Jusqu’à ${plural(max, 'correction')}`, lanes: agents, text: `Des plus graves aux moins graves${agents > 1 ? `, ${agents} à la fois dans des copies isolées` : ', une à la fois'}. Chacune a son commit et sa preuve.`, more: contest ? 'Tournoi : un défaut critique, ou qui a déjà résisté, est confié à plusieurs IA. Chaque solution doit passer les tests écrits par les autres, et la meilleure est gardée.' : '' },
    { title: 'Tests renforcés', text: 'L’IA écrit des tests pour les bugs glissés qui étaient passés inaperçus.', more: 'Ils sont gardés seulement s’ils en attrapent au moins un de plus.' },
    ...(trialOn && !without ? [{ title: 'Nouvelle épreuve', text: 'La même qu’au début, pour comparer.' }] : []),
    { title: 'Bilan', text: 'Ce qui est corrigé, prouvé, et ce qui reste à traiter.', more: 'À retrouver à tout moment dans le menu Actions du projet, « Bilan de la Cure ».' },
  ];
}

function planIssues() {
  const direct = bypassPipelineInput?.checked;
  return [
    { title: 'Choix de l’issue', text: `Parmi celles ouvertes par AIM, la plus ancienne d’abord. ${plural(Number(maxIssuesInput.value) || 1, 'issue')} au plus par projet.`, more: 'Pour en corriger une autre, ouvre la liste des issues du projet et clique sur « Corriger ».' },
    direct
      ? { title: 'Correction directe', text: 'L’IA lit l’issue, corrige et teste en une passe.', more: 'Pour un problème lourd, décoche « Mode direct » dans les Réglages détaillés : l’IA cadre, enquête et planifie d’abord.' }
      : { title: 'Cadrage, enquête et plan', text: 'L’IA étudie le problème avant de corriger. S’il lui manque une décision, elle te pose la question.' },
    ...commitStages(),
  ];
}

/* ---------- Protections ---------- */

function protections() {
  const cure = runMode === 'cure';
  const guard = planSettings['behavior.gardien'] ?? 'cure';
  const cap = Number(planSettings['behavior.cureMaxTokens'] ?? 6);
  const proof = planSettings['behavior.preuve'] ?? 'souple';
  const cage = {
    claude: [true, 'Liste fermée', 'Claude ne peut lancer que des commandes connues : tests, lint, lecture.'],
    codex: [true, 'Bac à sable', 'ChatGPT travaille sans réseau et ne peut écrire que dans le projet.'],
    agy: planOn('features.isolationGemini')
      ? [true, 'Bac à sable', 'Gemini travaille sans réseau et ne peut écrire ni commander en dehors du projet.', 'Isoler Gemini']
      : [false, 'Désactivée', 'Gemini travaille sans aucune restriction.', 'Isoler Gemini'],
    grok: [true, 'Liste fermée', 'Grok ne peut lancer que des commandes connues : tests, lint, lecture. Sous Linux et macOS, un bac à sable s’y ajoute.'],
  }[pool];
  return [
    { name: 'Retour arrière', on: true, state: 'Toujours', text: 'Un changement trop gros, qui casse un test ou touche un fichier protégé est annulé. Tu peux le relire dans « Correctifs refusés ».' },
    { name: 'Preuve par le test', on: proof !== 'off', state: { off: 'Désactivée', souple: 'Souple', stricte: 'Stricte' }[proof], text: 'La correction doit être démontrée par un test qui échoue sans elle.', search: 'Preuve par le test' },
    { name: 'Gardien des comportements', on: guard === 'toujours' || (guard === 'cure' && cure), state: guard === 'off' ? 'Désactivé' : guard === 'cure' && !cure ? 'Pendant une Cure' : 'Actif', text: 'Refuse une correction qui change autre chose que le défaut visé.', search: 'Gardien des comportements' },
    { name: 'Contre-expertise', on: reviewInput.checked && !reviewInput.disabled, state: reviewInput.checked && !reviewInput.disabled ? 'Activée' : 'Désactivée', text: 'Une seconde IA relit chaque changement avant le commit.', open: 'engine-more' },
    { name: 'IA isolée', on: cage[0], state: cage[1], text: cage[2], search: cage[3] },
    ...(cure ? [{ name: 'Plafond de tokens', on: cap > 0, state: cap > 0 ? `${cap} M par projet` : 'Sans limite', text: 'Relectures du cache non comptées. Une fois atteint, l’étape en cours se termine et AIM passe au bilan.', search: 'Plafond de tokens par Cure' }] : []),
  ];
}

const BACKSTAGE = [
  ['features.lecons', 'Leçons des refus', 'L’IA connaît les raisons des refus précédents sur ce projet et évite de recommencer.'],
  ['features.contagion', 'Contagion entre projets', 'Un défaut prouvé dans un projet est aussi recherché dans tes autres projets.'],
  ['features.reposSousAgents', 'Repos des sous-agents', 'Un sous-agent qui ne trouve plus rien laisse sa place aux autres pendant quelques tours.'],
  ['features.consigneEvoluee', 'Consigne issue du banc d’essai', 'L’IA suit la méthode qui a obtenu les meilleurs résultats sur des défauts connus, s’il y en a une.'],
];

/* ---------- Rendu ---------- */

const PLAN_INTRO = {
  entretien: 'Pour tous les jours : de petits changements, faciles à relire.',
  cure: 'Pour une vraie remise à niveau. Consomme bien plus de tokens qu’une passe : commence par un seul projet.',
  issues: 'Pour vider la liste des problèmes déjà repérés par AIM.',
};

function stageHtml(stage) {
  const head = `<strong>${esc(stage.title)}</strong><span>${esc(stage.text)}</span>`;
  return `<li class="stage${stage.skipped ? ' is-skipped' : ''}">${railHtml(stage.lanes)}${stage.more
    ? `<details class="stage-body"><summary>${head}</summary><p>${esc(stage.more)}</p></details>`
    : `<div class="stage-body">${head}</div>`}</li>`;
}

function guardHtml(g) {
  const label = `<span class="guard-name">${esc(g.name)}</span><span class="guard-state">${esc(g.state)}</span><span class="guard-text">${esc(g.text)}</span>`;
  const target = g.open ? `data-open-details="${esc(g.open)}"` : g.search ? `data-open-setting="${esc(g.search)}"` : '';
  return `<li class="guard ${g.on ? 'is-on' : 'is-off'}">${target ? `<button type="button" ${target} title="Régler">${label}</button>` : `<div>${label}</div>`}</li>`;
}

function renderPlan() {
  const projects = selectedProjects();
  const stages = runMode === 'cure' ? planCure(projects) : runMode === 'issues' ? planIssues() : planEntretien(projects);
  const lanes = Math.max(1, ...stages.map((s) => s.lanes || 1));
  const dry = dryRunInput.checked ? '<p class="plan-dry">Simulation : les étapes sont montrées, ton code n’est pas modifié.</p>' : '';
  const html = `<div><p class="plan-intro">${esc(PLAN_INTRO[runMode])}</p>${dry}
    ${stages.length ? `<ol class="stages" style="--rail:${Math.min(6, lanes) * 13 + 14}px">${stages.map(stageHtml).join('')}</ol>` : '<p class="empty">Rien à faire avec ces réglages. Ajoute au moins une passe, ou coche les issues ou les PR.</p>'}</div>
    <div><h3>Ce qui protège ton code</h3>
    <ul class="guards">${protections().map(guardHtml).join('')}</ul>
    <details class="more plan-more"><summary>En coulisses</summary>
      <ul class="guards">${BACKSTAGE.map(([key, name, text]) => guardHtml({ name, text, on: planOn(key), state: planOn(key) ? 'Actif' : 'Désactivé', search: name })).join('')}</ul>
    </details></div>`;
  if (html === planHtml) return;
  // Les explications dépliées le restent quand un réglage change le programme.
  const open = new Set([...planEl.querySelectorAll('details[open]')].map((d) => (d.querySelector('strong') ?? d.firstElementChild).textContent));
  planHtml = html;
  planEl.innerHTML = html;
  for (const d of planEl.querySelectorAll('details')) d.open = open.has((d.querySelector('strong') ?? d.firstElementChild).textContent);
}

planEl.addEventListener('click', (e) => {
  const setting = e.target.closest('[data-open-setting]');
  if (setting) window.openConfig?.(setting.dataset.openSetting);
  const target = e.target.closest('[data-open-details]');
  if (!target) return;
  const details = $(target.dataset.openDetails);
  details.open = true;
  details.scrollIntoView({ block: 'nearest' });
  details.querySelector('input, button')?.focus();
});

/* ---------- Programme ou suivi ---------- */

function setRunView(view) {
  runPanel.dataset.view = view;
  $('run-title').textContent = view === 'plan' ? 'Ce qui va se passer' : (isRunning ? 'En direct' : 'Suivi');
  planEl.hidden = view !== 'plan';
  $('live').hidden = view !== 'live';
  for (const btn of $('run-view').children) btn.setAttribute('aria-pressed', String(btn.dataset.runView === view));
}

$('run-view').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-run-view]');
  if (btn) setRunView(btn.dataset.runView);
});

function applyPlanConfig(values) {
  planSettings = values;
  document.body.classList.toggle('focus-run', values['features.focusRun'] !== false);
  renderPlan();
}

setRunView(isRunning || queue.length ? 'live' : 'plan');
renderPlan();
