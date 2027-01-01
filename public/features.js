/* Pilote par quota, boîte à idées et correctifs refusés. Chargé après app.js, dont il reprend les outils. */

const pilotModeEl = $('pilot-mode');
const pilotBar = $('pilot-bar');
const ideaModal = $('idea-modal');
const ideaForm = $('idea-form');
const ideaText = $('idea-text');
const ideaSubmit = $('idea-submit');
const ideaClose = ideaModal.querySelector('[data-close]');
const batchIssueModal = $('batch-issue-modal');
const batchIssueForm = $('batch-issue-form');
const batchIssueTitle = $('batch-issue-title');
const batchIssueText = $('batch-issue-text');
const batchIssueRun = $('batch-issue-run');
const batchIssueSubmit = $('batch-issue-submit');
const batchIssueFeedback = $('batch-issue-feedback');
const batchIssueResults = $('batch-issue-results');
const batchIssueClose = batchIssueModal ? batchIssueModal.querySelector('[data-close]') : null;
const patchModal = $('patch-modal');
const patchBody = $('patch-modal-body');
let pilotState = { mode: 'off', offer: null, hint: null };
let pilotModePending = false;
let pilotOfferPending = null;
let ideaProjectId = null;
let patchProjectId = null;

/* ---------- Pilote ---------- */

function renderPilot() {
  const { mode, offer, hint } = pilotState;
  pilotModeEl.querySelectorAll('[data-pilot]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.pilot === mode));
    btn.disabled = pilotModePending;
  });
  let html = '';
  if (mode !== 'off' && offer) {
    const yes = pilotOfferPending === 'yes' ? 'Envoi…' : (offer.kind === 'launch' ? 'Lancer' : 'Basculer');
    const no = pilotOfferPending === 'no' ? 'Envoi…' : (offer.kind === 'notice' ? 'Vu' : 'Ignorer');
    const off = pilotOfferPending ? 'disabled' : '';
    html = `<span>${esc(offer.message)}</span><span class="pilot-actions">
      ${offer.kind === 'notice' ? '' : `<button type="button" class="btn btn-sm btn-primary" data-offer="yes" ${off}>${yes}</button>`}
      <button type="button" class="btn btn-sm" data-offer="no" ${off}>${no}</button></span>`;
  } else if (mode !== 'off' && hint && hint.from === pool && !isRunning) {
    html = mode === 'auto'
      ? `<span>${esc(hint.message)} Le remplacement se fera au lancement.</span>`
      : `<span>${esc(hint.message)}</span><span class="pilot-actions"><button type="button" class="btn btn-sm btn-primary" data-switch="${esc(hint.to)}">Basculer</button></span>`;
  }
  if (typeof renderEngineSummary === 'function') renderEngineSummary();
  pilotBar.innerHTML = html;
  pilotBar.hidden = !html;
}

async function refreshPilot() {
  try {
    const query = new URLSearchParams({ provider: pool, model: currentModel() || '' });
    const res = await fetch(`/api/pilot?${query}`);
    if (res.ok) pilotState = await res.json();
  } catch {
    // le bandeau de reconnexion signale déjà le problème
  }
  renderPilot();
}

pilotModeEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-pilot]');
  if (!btn || btn.disabled || pilotModePending) return;
  pilotModePending = true;
  renderPilot();
  try {
    const res = await postJson('/api/pilot', { mode: btn.dataset.pilot });
    if (!res.ok) showError(res.data.error || 'Réglage du pilote non enregistré.');
    await refreshPilot();
  } finally {
    pilotModePending = false;
    renderPilot();
  }
});

pilotBar.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-switch]');
  if (target) {
    if (target.disabled) return;
    pool = target.dataset.switch;
    savePrefs();
    renderPools();
    renderPicker();
    await refreshPilot();
    return;
  }
  const answer = e.target.closest('[data-offer]');
  if (!answer || answer.disabled || pilotOfferPending || !pilotState.offer) return;
  pilotOfferPending = answer.dataset.offer;
  renderPilot();
  try {
    const res = await postJson('/api/pilot', { key: pilotState.offer.key, accept: pilotOfferPending === 'yes' });
    if (!res.ok) showError(res.data.error || 'Action impossible.');
    await refreshPilot();
  } finally {
    pilotOfferPending = null;
    renderPilot();
  }
});

poolsEl.addEventListener('click', () => refreshPilot());
pickerEl.addEventListener('click', () => refreshPilot());

/* ---------- Boîte à idées ---------- */

function openIdeaModal(projectId) {
  const project = projectsData.find((p) => p.id === projectId);
  if (!project) return;
  if (ideaProjectId !== projectId) ideaForm.reset();
  ideaProjectId = projectId;
  $('idea-modal-title').textContent = `Idée pour ${project.name}`;
  $('idea-feedback').textContent = '';
  ideaModal.showModal();
  ideaText.focus();
}

ideaModal.addEventListener('cancel', (e) => { if (ideaSubmit.disabled) e.preventDefault(); });

ideaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (ideaSubmit.disabled) return;
  const feedback = $('idea-feedback');
  feedback.textContent = '';
  ideaClose.disabled = true;
  ideaText.readOnly = true;
  let created;
  try {
    created = await withButtonLoading(ideaSubmit, 'Envoi…', () => postJson('/api/idea', {
      projectId: ideaProjectId, text: ideaText.value, provider: pool, model: currentModel(),
    }));
  } finally {
    ideaClose.disabled = false;
    ideaText.readOnly = false;
  }
  if (!created.ok) {
    feedback.textContent = created.data.error || 'Idée non enregistrée.';
    return;
  }
  ideaForm.reset();
  ideaModal.close();
  await refreshStatus();
});

/* ---------- Correction multi-projets (issues GitHub) ---------- */

function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
}

function updateBatchSubmitLabel() {
  if (!batchIssueSubmit || !batchIssueRun) return;
  batchIssueSubmit.textContent = batchIssueRun.checked
    ? 'Créer les issues et lancer'
    : 'Créer les issues GitHub';
}

function openBatchIssueModal() {
  if (!batchIssueModal) return;
  const targets = typeof selectedProjects === 'function' ? selectedProjects() : [];
  if (!targets.length) return;
  const maxProjects = Number(window.__batchIssueMaxProjects) || 10;
  batchIssueFeedback.textContent = targets.length > maxProjects
    ? `Tu as coché ${targets.length} projets (maximum : ${maxProjects} par lot).`
    : '';
  batchIssueResults.hidden = true;
  batchIssueResults.innerHTML = '';
  batchIssueRun.checked = window.__batchIssueRunByDefault !== false;
  batchIssueRun.disabled = isRunning;
  if (isRunning) batchIssueRun.checked = false;
  updateBatchSubmitLabel();
  $('batch-issue-modal-subtitle').textContent = `${targets.length} projet(s) : ${targets.map((p) => p.name).join(', ')}`;
  batchIssueModal.showModal();
  batchIssueText.focus();
}

if (batchIssueModal && batchIssueForm) {
  batchIssueRun.addEventListener('change', updateBatchSubmitLabel);
  batchIssueModal.addEventListener('cancel', (e) => { if (batchIssueSubmit.disabled) e.preventDefault(); });
  batchIssueForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (batchIssueSubmit.disabled) return;
    const targets = typeof selectedProjects === 'function' ? selectedProjects() : [];
    if (!targets.length) {
      batchIssueFeedback.textContent = 'Sélectionne au moins un projet.';
      return;
    }
    batchIssueFeedback.textContent = '';
    batchIssueResults.hidden = true;
    batchIssueResults.innerHTML = '';
    batchIssueClose.disabled = true;
    batchIssueTitle.readOnly = true;
    batchIssueText.readOnly = true;
    batchIssueRun.disabled = true;

    let res;
    try {
      res = await withButtonLoading(batchIssueSubmit, 'Création…', () => postJson('/api/batch-issue', {
        ...engineChoice(),
        projectIds: targets.map((p) => p.id),
        title: batchIssueTitle.value,
        text: batchIssueText.value,
        runNow: batchIssueRun.checked && !isRunning,
        dryRun: dryRunInput.checked,
      }));
    } finally {
      batchIssueClose.disabled = false;
      batchIssueTitle.readOnly = false;
      batchIssueText.readOnly = false;
      batchIssueRun.disabled = isRunning;
      updateBatchSubmitLabel();
    }

    const items = Array.isArray(res.data?.results) ? res.data.results : [];
    const hasFailure = items.some((r) => !r.ok);
    if (items.length > 0) {
      batchIssueResults.innerHTML = items.map((r) => {
        if (r.ok) {
          const href = safeHttpUrl(r.url);
          const ref = r.issueNumber ? `#${r.issueNumber}` : 'issue créée';
          const link = href
            ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(ref)}</a>`
            : esc(ref);
          return `<li class="batch-ok"><strong>${esc(r.projectName)}</strong> : ${link}</li>`;
        }
        return `<li class="batch-bad"><strong>${esc(r.projectName)}</strong> : ${esc(r.error || 'échec')}</li>`;
      }).join('');
      batchIssueResults.hidden = false;
    }

    if (!res.ok) {
      batchIssueFeedback.textContent = res.data?.error || 'Impossible de créer les issues.';
      return;
    }

    if (res.data?.error) {
      batchIssueFeedback.textContent = res.data.error;
    }

    await refreshStatus();
    if (!hasFailure && !res.data?.error) {
      batchIssueForm.reset();
      batchIssueResults.hidden = true;
      batchIssueModal.close();
    }
  });
}

/* ---------- Bilan de la Cure ---------- */

const CURE_STATES = { corrigé: ['ok', 'Corrigé'], ouvert: ['', 'À traiter'], 'non résolu': ['bad', 'Non résolu'], écarté: ['', 'Écarté'] };

async function openCureModal(project) {
  const modal = $('cure-modal');
  const body = $('cure-modal-body');
  $('cure-modal-title').textContent = `Cure : ${project.name}`;
  body.innerHTML = '<p class="empty">Lecture…</p>';
  modal.showModal();
  const res = await fetch(`/api/cure?${new URLSearchParams({ projectId: project.id })}`).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data) {
    body.innerHTML = `<p class="empty">${esc(data?.error || 'Bilan illisible.')}</p>`;
    return;
  }
  if (!data.debut) {
    body.innerHTML = '<p class="empty">Pas encore de Cure pour ce projet. Coche-le, choisis « Cure », puis lance.</p>';
    return;
  }
  const of = (state) => data.constats.filter((c) => c.etat === state);
  const fixed = of('corrigé');
  const group = (title, list) => (list.length ? `<h3>${title} (${list.length})</h3>${list.map((c) => {
    const [tone, label] = CURE_STATES[c.etat] || ['', c.etat];
    return `<article class="card">
      <div class="card-line"><strong>${esc(c.titre)}</strong><span class="${tone}">${esc(label)} · ${esc(c.gravite)}</span></div>
      <p>${esc(c.probleme || '')}</p>
      <p class="muted">${esc([c.fichier, c.preuve === 'prouvee' ? 'prouvé par un test' : '', c.commit ? `commit ${c.commit}` : '', c.note].filter(Boolean).join(' · '))}${c.issue && issueGithubUrl(project.id, c.issue) ? ` · <a href="${esc(issueGithubUrl(project.id, c.issue))}" target="_blank" rel="noreferrer">issue #${esc(c.issue)} ↗</a>` : ''}</p>
    </article>`;
  }).join('')}` : '');
  const proved = fixed.filter((c) => c.preuve === 'prouvee').length;
  const later = data.constats.filter((c) => c.plusTard);
  const todo = [...of('ouvert').filter((c) => !c.plusTard), ...of('non résolu')];
  const left = todo.length;
  const s = (n) => (n > 1 ? 's' : '');
  const meter = (label, n) => {
    if (!n?.essayes) return '';
    const pct = Math.round((100 * n.attrapes) / n.essayes);
    return `<div class="net-row"><span>${label}</span><span class="net-track" aria-hidden="true"><i style="width:${pct}%"></i></span><b>${pct} %</b></div>`;
  };
  const net = meter(data.fin ? 'Avant' : 'Mesuré', data.filet?.avant) + (data.fin ? meter('Après', data.filet?.apres) : '');
  const run = (label, n) => (n?.lignes ? meter(label, { essayes: n.lignes, attrapes: n.executees }) : '');
  const ran = run(data.fin ? 'Avant' : 'Mesuré', data.filet?.couvertureAvant) + (data.fin ? run('Après', data.filet?.couvertureApres) : '');
  const zones = data.filet?.zones ?? [];
  const zoneText = (z) => (z.etat === 'impossible' ? `impossible à tester sans changer le code : ${z.note}`
    : z.apres && z.avant ? `${z.avant.attrapes} bug${s(z.avant.attrapes)} caché${s(z.avant.attrapes)} sur ${z.avant.essayes} avant, ${z.apres.attrapes} sur ${z.apres.essayes} après` : 'les tests écrits n’ont pas été retenus');
  const scored = data.filet?.apres ?? data.filet?.avant;
  const netNote = [
    scored?.aveugle ? `Note calculée sur ${scored.essayes} bug${s(scored.essayes)} que l’IA n’a jamais vu${s(scored.essayes)}.` : data.fin ? 'Note flatteuse : l’IA avait vu ces bugs avant d’écrire les tests.' : '',
    data.filet?.langages?.length ? `Elle porte sur le code ${data.filet.langages.join(', ')} seulement.` : '',
    scored?.parLangage ? `Par langage : ${Object.entries(scored.parLangage).map(([name, n]) => `${name} ${Math.round((100 * n.attrapes) / n.essayes)} %`).join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  body.innerHTML = `<p class="cure-lead">${fixed.length
    ? `<b>${fixed.length} défaut${s(fixed.length)} corrigé${s(fixed.length)}</b>${proved ? `, dont ${proved} prouvé${s(proved)} par un test` : ''}.`
    : '<b>Aucun défaut corrigé pour l’instant.</b>'} ${left ? `Il en reste ${left} à traiter : relance une Cure pour continuer.` : later.length ? '' : 'Il ne reste rien à traiter.'}${later.length ? ` ${later.length} défaut${s(later.length)} mineur${s(later.length)} gardé${s(later.length)} pour plus tard : le mode Issues les corrige.` : ''}</p>
    ${net ? `<section class="net"><h3>Bugs glissés exprès que tes tests attrapent</h3>${net}<p class="muted">${esc(netNote)}</p></section>` : ''}
    ${ran ? `<section class="net"><h3>Code que tes tests font tourner</h3>${ran}<p class="muted">Code JavaScript seulement. Un code exécuté n’est pas forcément bien vérifié : c’est l’autre note qui le dit.</p></section>` : ''}
    ${zones.length ? `<section class="net"><h3>Zones choisies par AIM</h3><ul>${zones.map((z) => `<li><b>${esc(z.file)}</b>${z.fonctions.length ? ` (${esc(z.fonctions.slice(0, 3).join(', '))}${z.fonctions.length > 3 ? '…' : ''})` : ''} : ${esc(zoneText(z))}</li>`).join('')}</ul></section>` : ''}
    ${data.testsNonLances?.length ? `<p class="muted">Aucune vérification ne lance ces tests : ${esc(data.testsNonLances.slice(0, 5).join(', '))}${data.testsNonLances.length > 5 ? '…' : ''}. Ajoute leur commande aux vérifications du projet.</p>` : ''}
    ${group('Corrigés', fixed)}${group('À traiter', todo)}${group('Mineurs, pour plus tard', later)}${group('Écartés après vérification', of('écarté'))}`;
}

$('cure-modal-close').addEventListener('click', () => $('cure-modal').close());

/* ---------- Correctifs refusés ---------- */

function renderPatches() {
  const project = projectsData.find((p) => p.id === patchProjectId);
  if (!project) return;
  const model = modelsOfPool(pool).find((m) => m.id === currentModel());
  $('patch-modal-title').textContent = `Correctifs refusés : ${project.name}`;
  $('patch-modal-subtitle').textContent = `Réessayer utilise le moteur choisi : ${model?.label || pool}`;
  patchBody.innerHTML = (project.patches || []).map((p) => {
    const issueUrl = p.issue ? issueGithubUrl(patchProjectId, p.issue) : null;
    const issueLink = issueUrl
      ? `<a class="btn btn-sm" href="${esc(issueUrl)}" target="_blank" rel="noreferrer" title="Ouvrir l’issue #${esc(p.issue)} sur GitHub">Issue #${esc(p.issue)} ↗</a>`
      : '';
    return `<article class="card" data-patch="${esc(p.id)}">
      <div class="card-line"><strong>${esc(p.title)}</strong><span class="muted">${esc(new Date(p.date).toLocaleString('fr-FR'))} · ${esc(p.model)}</span></div>
      <p>${esc(p.reason)}</p>
      <div class="card-line">
        <span class="row-actions">
          <button type="button" class="btn btn-sm" data-patch-act="view">Voir le diff</button>
          ${issueLink}
          <button type="button" class="btn btn-sm btn-primary" data-patch-act="retry" ${isRunning ? 'disabled' : ''}>Réessayer</button>
        </span>
        <button type="button" class="btn btn-sm btn-danger" data-patch-act="delete">Supprimer</button>
      </div>
      <pre class="log patch-diff" hidden></pre>
    </article>`;
  }).join('') || '<p class="empty">Aucun correctif conservé.</p>';
}

function openPatchModal(projectId) {
  patchProjectId = projectId;
  renderPatches();
  patchModal.showModal();
}

function retryPatch(projectId, patchId, modal, btn) {
  return startSingleRun({ projects: [projectId], retryPatch: patchId, dryRun: dryRunInput.checked }, modal, btn);
}

patchBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-patch-act]');
  if (!btn) return;
  const card = btn.closest('[data-patch]');
  const id = card.dataset.patch;
  const act = btn.dataset.patchAct;
  if (act === 'retry') {
    await retryPatch(patchProjectId, id, patchModal, btn);
  } else if (act === 'view') {
    const pre = card.querySelector('.patch-diff');
    if (!pre.hidden) {
      pre.hidden = true;
      return;
    }
    if (btn.getAttribute('aria-disabled') === 'true') return;
    // aria-disabled (et non disabled) : le bouton garde le focus clavier pendant le chargement
    btn.setAttribute('aria-disabled', 'true');
    const prevText = btn.textContent;
    btn.textContent = 'Chargement…';
    try {
      const res = await fetch(`/api/patch?${new URLSearchParams({ projectId: patchProjectId, id })}`).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      pre.textContent = data ? `${data.output ? `${data.output}\n\n` : ''}${data.diff}` : 'Correctif illisible.';
      pre.hidden = false;
    } finally {
      btn.removeAttribute('aria-disabled');
      btn.textContent = prevText;
    }
  } else if (btn.getAttribute('aria-disabled') !== 'true' && window.confirm('Supprimer définitivement ce correctif refusé ?')) {
    btn.setAttribute('aria-disabled', 'true');
    const prevText = btn.textContent;
    btn.textContent = 'Suppression…';
    try {
      const res = await postJson('/api/patch-delete', { projectId: patchProjectId, id });
      if (!res.ok) window.alert(res.data.error || 'Correctif non supprimé.');
      await refreshStatus();
      renderPatches();
    } finally {
      btn.removeAttribute('aria-disabled');
      btn.textContent = prevText;
    }
  }
});

/* ---------- Dossier d'une issue : fil du pipeline et réponses ---------- */

const issueModal = $('issue-modal');
const issueBody = $('issue-modal-body');
let issueView = { projectId: null, number: null, thread: null };

/* Texte du pipeline : échappé d'abord, puis seulement gras, italique et code. */
function threadText(text) {
  return esc(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:]|$)/g, '$1<em>$2</em>');
}

function renderThreadEntry(e) {
  const who = e.kind === 'bot' ? 'Auto-Improve' : (e.author || 'Quelqu’un');
  const when = e.createdAt ? new Date(e.createdAt).toLocaleString('fr-FR') : '';
  return `<article class="card thread-entry thread-${esc(e.kind)}">
    <div class="card-line"><strong>${esc(e.stage)}</strong><span class="muted">${esc(who)}${when ? ` · ${esc(when)}` : ''}</span></div>
    <div class="thread-text">${threadText(e.body)}</div>
  </article>`;
}

function renderReplyForm(thread) {
  const off = isRunning ? 'disabled' : '';
  const questions = thread.waiting && thread.questions.length
    ? `<p><strong>Ta réponse est attendue.</strong> Laisse vide ce qui t’est égal : l’hypothèse indiquée sera retenue.</p>` + thread.questions.map((q, i) => `<label class="reply-q">
        <span>${i + 1}. ${esc(q.question)}</span>
        <textarea rows="2" maxlength="1500" data-reply-q="${i}" placeholder="Hypothèse retenue sans réponse : ${esc(q.hypothese)}" aria-label="Réponse à la question ${i + 1}"></textarea>
        <button type="button" class="btn btn-sm" data-reply-take="${i}">Prendre l’hypothèse</button>
      </label>`).join('')
    : `<label class="reply-q"><span>${thread.waiting ? 'Ta réponse (la question n’a pas pu être découpée)' : 'Ajouter un commentaire (lu par le pipeline au prochain passage)'}</span>
        <textarea rows="3" maxlength="5000" data-reply-free placeholder="Écris ici" aria-label="Commentaire"></textarea></label>`;
  return `<form class="card reply-form" data-reply-form>
    ${questions}
    <p id="issue-reply-feedback" class="flag-bad" role="alert"></p>
    <div class="card-line">
      <span class="row-actions">
        <button type="submit" class="btn btn-primary" data-reply-go="later">Envoyer</button>
        <button type="submit" class="btn" data-reply-go="now" ${off} title="Envoie la réponse puis relance la correction de cette issue">Envoyer et corriger maintenant</button>
      </span>
    </div>
  </form>`;
}

function renderIssueModal() {
  const { thread } = issueView;
  const project = projectsData.find((p) => p.id === issueView.projectId);
  $('issue-modal-title').textContent = thread ? `#${thread.number} ${thread.title}` : `Issue #${issueView.number}`;
  if (!thread) return;
  const flags = thread.labels.filter((l) => ISSUE_STATES[l]).map((l) => ISSUE_STATES[l][0]);
  $('issue-modal-subtitle').innerHTML = `${esc(project?.name || '')} · ${esc(thread.state === 'OPEN' ? 'ouverte' : 'fermée')}${flags.length ? ` · ${esc(flags.join(' · '))}` : ''} · <a href="${esc(safeUrl(thread.url))}" target="_blank" rel="noreferrer">GitHub</a>`;
  issueBody.innerHTML = thread.entries.map(renderThreadEntry).join('') + (thread.state === 'OPEN' ? renderReplyForm(thread) : '');
}

async function loadIssueThread() {
  const { projectId, number } = issueView;
  const res = await fetch(`/api/issue?${new URLSearchParams({ projectId, number })}`).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) {
    issueBody.innerHTML = `<p class="flag-bad" role="alert">${esc(data.error || 'Issue illisible (gh est-il connecté ?).')}</p>`;
    return false;
  }
  issueView.thread = data;
  renderIssueModal();
  return true;
}

async function openIssueModal(projectId, number) {
  issueView = { projectId, number, thread: null };
  $('issue-modal-title').textContent = `Issue #${number}`;
  $('issue-modal-subtitle').textContent = '';
  issueBody.innerHTML = '<p class="muted">Chargement…</p>';
  issueModal.showModal();
  if (await loadIssueThread() && issueView.thread.waiting) {
    issueBody.querySelector('[data-reply-form]')?.scrollIntoView({ block: 'center' });
  }
}

issueBody.addEventListener('click', (e) => {
  const take = e.target.closest('[data-reply-take]');
  if (!take) return;
  const i = Number(take.dataset.replyTake);
  const field = issueBody.querySelector(`[data-reply-q="${i}"]`);
  if (field) field.value = issueView.thread.questions[i]?.hypothese || '';
});

/* La réponse est publiée en commentaire (avec le compte gh) : le pipeline la lit comme n'importe quelle réponse sur GitHub. */
function composeReply() {
  const free = issueBody.querySelector('[data-reply-free]');
  if (free) return free.value.trim();
  const { questions } = issueView.thread;
  return questions
    .map((q, i) => {
      const answer = issueBody.querySelector(`[data-reply-q="${i}"]`)?.value.trim();
      return answer ? `${i + 1}. ${q.question}\n   → ${answer}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

issueBody.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target.closest('[data-reply-form]');
  if (!form || form.dataset.busy === '1') return;
  const feedback = $('issue-reply-feedback');
  const submitter = e.submitter || form.querySelector('[data-reply-go="later"]');
  const now = submitter?.dataset.replyGo === 'now';
  const text = composeReply();
  if (!text) {
    feedback.textContent = 'Écris au moins une réponse.';
    return;
  }
  feedback.textContent = '';
  const buttons = [...form.querySelectorAll('button[type="submit"]')];
  const wasDisabled = new Map(buttons.map((b) => [b, b.disabled]));
  form.dataset.busy = '1';
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await withButtonLoading(submitter, 'Envoi…', async () => {
      const res = await postJson('/api/issue-reply', { projectId: issueView.projectId, number: issueView.number, text });
      if (!res.ok) {
        feedback.textContent = res.data.error || 'Réponse non publiée.';
        return;
      }
      if (now) {
        issueModal.close();
        await startSingleRun({
          projects: [issueView.projectId], catalogIterations: 0, runIssues: false, runPrs: false,
          dryRun: dryRunInput.checked, specificIssue: issueView.number,
        }, null, null);
      } else {
        await loadIssueThread();
      }
      await refreshStatus();
    });
  } finally {
    delete form.dataset.busy;
    buttons.forEach((b) => { b.disabled = wasDisabled.get(b) ?? false; });
  }
});

for (const modal of [ideaModal, patchModal, issueModal]) {
  const close = () => { if (modal !== ideaModal || !ideaSubmit.disabled) modal.close(); };
  modal.querySelector('[data-close]').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
}

refreshPilot();
setInterval(refreshPilot, 120_000);
