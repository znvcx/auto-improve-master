/* Pilote par quota, boîte à idées et correctifs refusés. Chargé après app.js, dont il reprend les outils. */

const pilotModeEl = $('pilot-mode');
const pilotBar = $('pilot-bar');
const ideaModal = $('idea-modal');
const ideaForm = $('idea-form');
const patchModal = $('patch-modal');
const patchBody = $('patch-modal-body');
let pilotState = { mode: 'off', offer: null, hint: null };
let ideaProjectId = null;
let patchProjectId = null;

/* ---------- Pilote ---------- */

function renderPilot() {
  const { mode, offer, hint } = pilotState;
  pilotModeEl.querySelectorAll('[data-pilot]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.pilot === mode));
  });
  let html = '';
  if (mode !== 'off' && offer) {
    const yes = offer.kind === 'launch' ? 'Lancer' : 'Basculer';
    html = `<span>${esc(offer.message)}</span><span class="pilot-actions">
      ${offer.kind === 'notice' ? '' : `<button type="button" class="btn btn-sm btn-primary" data-offer="yes">${yes}</button>`}
      <button type="button" class="btn btn-sm" data-offer="no">${offer.kind === 'notice' ? 'Vu' : 'Ignorer'}</button></span>`;
  } else if (mode !== 'off' && hint && hint.from === pool && !isRunning) {
    html = mode === 'auto'
      ? `<span>${esc(hint.message)} Le remplacement se fera au lancement.</span>`
      : `<span>${esc(hint.message)}</span><span class="pilot-actions"><button type="button" class="btn btn-sm btn-primary" data-switch="${esc(hint.to)}">Basculer</button></span>`;
  }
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
  if (!btn) return;
  const res = await postJson('/api/pilot', { mode: btn.dataset.pilot });
  if (!res.ok) showError(res.data.error || 'Réglage du pilote non enregistré.');
  await refreshPilot();
});

pilotBar.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-switch]');
  if (target) {
    pool = target.dataset.switch;
    savePrefs();
    renderPools();
    renderPicker();
    await refreshPilot();
    return;
  }
  const answer = e.target.closest('[data-offer]');
  if (!answer || !pilotState.offer) return;
  const res = await postJson('/api/pilot', { key: pilotState.offer.key, accept: answer.dataset.offer === 'yes' });
  if (!res.ok) showError(res.data.error || 'Action impossible.');
  await refreshPilot();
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
  $('idea-title').focus();
}

ideaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const feedback = $('idea-feedback');
  await withButtonLoading($('idea-submit'), 'Envoi…', async () => {
    const res = await postJson('/api/idea', {
      projectId: ideaProjectId, title: $('idea-title').value, details: $('idea-details').value,
    });
    if (!res.ok) {
      feedback.textContent = res.data.error || 'Idée non enregistrée.';
      return;
    }
    ideaForm.reset();
    ideaModal.close();
    await refreshStatus();
  });
});

/* ---------- Correctifs refusés ---------- */

function renderPatches() {
  const project = projectsData.find((p) => p.id === patchProjectId);
  if (!project) return;
  const model = modelsOfPool(pool).find((m) => m.id === currentModel());
  $('patch-modal-title').textContent = `Correctifs refusés : ${project.name}`;
  $('patch-modal-subtitle').textContent = `Réessayer utilise le moteur choisi : ${model?.label || pool}`;
  patchBody.innerHTML = (project.patches || []).map((p) => `<article class="card" data-patch="${esc(p.id)}">
      <div class="card-line"><strong>${esc(p.title)}</strong><span class="muted">${esc(new Date(p.date).toLocaleString('fr-FR'))} · ${esc(p.model)}</span></div>
      <p>${esc(p.reason)}</p>
      <div class="card-line">
        <span class="row-actions">
          <button type="button" class="btn btn-sm" data-patch-act="view">Voir le diff</button>
          <button type="button" class="btn btn-sm btn-primary" data-patch-act="retry" ${isRunning ? 'disabled' : ''}>Réessayer</button>
        </span>
        <button type="button" class="btn btn-sm btn-danger" data-patch-act="delete">Supprimer</button>
      </div>
      <pre class="log patch-diff" hidden></pre>
    </article>`).join('') || '<p class="empty">Aucun correctif conservé.</p>';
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
    const res = await fetch(`/api/patch?${new URLSearchParams({ projectId: patchProjectId, id })}`).catch(() => null);
    const data = res?.ok ? await res.json() : null;
    pre.textContent = data ? `${data.output ? `${data.output}\n\n` : ''}${data.diff}` : 'Correctif illisible.';
    pre.hidden = false;
  } else if (window.confirm('Supprimer définitivement ce correctif refusé ?')) {
    await postJson('/api/patch-delete', { projectId: patchProjectId, id });
    await refreshStatus();
    renderPatches();
  }
});

for (const modal of [ideaModal, patchModal]) {
  modal.querySelector('[data-close]').addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.close(); });
}

refreshPilot();
setInterval(refreshPilot, 120_000);
