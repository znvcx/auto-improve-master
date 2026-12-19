/* Fin de journée : aperçu de ce qui sera fait, puis exécution dans le suivi du cycle. */
(() => {
  const modal = document.getElementById('wrapup-modal');
  const body = document.getElementById('wrapup-body');
  const opener = document.getElementById('btn-wrapup');
  let plans = [];

  const STEP_HELP = {
    pull: 'Avance rapide seulement : rien n’est fusionné ni écrasé.',
    runner: 'Copie la dernière version du script dans le projet, en commit séparé.',
    checks: 'Si une vérification échoue, rien n’est poussé ni déployé pour ce projet.',
    push: 'Jamais de push forcé.',
  };

  function prodText(a) {
    const p = a.prod || {};
    if (p.type === 'yunohost') {
      if (!p.lastRelease) return 'Aucune release publiée pour l’instant.';
      return p.pendingCommits
        ? `Dernière release ${p.lastRelease}, ${p.pendingCommits} commit${p.pendingCommits > 1 ? 's' : ''} depuis.`
        : `Production à jour (${p.lastRelease}).`;
    }
    if (p.unknown) return p.note || 'État de la production inconnu.';
    if (p.upToDate) return 'La production a déjà ce code.';
    return p.lastDeployAt
      ? `Dernier déploiement réussi le ${new Date(p.lastDeployAt).toLocaleString('fr-FR')}, avec un code plus ancien.`
      : 'Aucun déploiement réussi trouvé.';
  }

  function renderAction(plan, a) {
    const key = `${plan.id}-${a.id}`;
    if (a.id === 'commit') {
      const files = a.files.map((f) => `<li><code>${esc(f)}</code></li>`).join('') + (a.more ? `<li>… et ${a.more} autre(s)</li>` : '');
      return `<li>
        <label class="su-inline"><input type="checkbox" data-commit="${esc(plan.id)}" checked> <b>${esc(a.label)}</b></label>
        <input type="text" class="wu-message" data-message="${esc(plan.id)}" value="${esc(a.message)}" maxlength="200" aria-label="Message de commit pour ${esc(plan.name)}">
        <details><summary class="muted">Voir les fichiers</summary><ul class="su-files">${files}</ul></details>
        <small class="muted">Décoche si ce travail n’est pas prêt : il restera en place, non commité, et la mise en production de ce projet sera sautée.</small>
      </li>`;
    }
    if (a.id === 'deploy') {
      const version = a.prod?.type === 'yunohost'
        ? `<label class="su-inline">Version <input type="text" data-version="${esc(plan.id)}" value="${esc(a.version)}" pattern="\\d+\\.\\d+\\.\\d+" size="9" aria-label="Version à publier"></label>`
        : '';
      return `<li>
        <label class="su-inline"><input type="checkbox" data-deploy="${esc(plan.id)}" ${a.recommended ? 'checked' : ''}> <b>${esc(a.label)}</b></label>
        <small class="muted">${esc(prodText(a))}${a.recommended ? '' : ' Coché seulement si tu le veux quand même.'}</small>
        ${version}
      </li>`;
    }
    return `<li id="${esc(key)}"><b>${esc(a.label)}</b>${STEP_HELP[a.id] ? `<small class="muted">${esc(STEP_HELP[a.id])}</small>` : ''}</li>`;
  }

  function renderPlan(plan) {
    const has = plan.actions.length > 0;
    const blockers = plan.blockers.map((b) => `<div class="su-alert su-warn"><p>${esc(b)}</p></div>`).join('');
    const notes = plan.notes.map((n) => `<small class="muted">${esc(n)}</small>`).join('');
    const content = has
      ? `<ol class="wu-actions">${plan.actions.map((a) => renderAction(plan, a)).join('')}</ol>`
      : (plan.blockers.length ? '' : '<p class="su-ok-text">✓ Déjà à jour : rien à faire.</p>');
    return `<section class="wu-project" style="--accent-project:${esc(plan.color || 'var(--accent)')}">
      <label class="wu-title"><input type="checkbox" data-include="${esc(plan.id)}" ${has ? 'checked' : 'disabled'}>
        <span class="su-color" style="background:${esc(plan.color || 'var(--accent)')}"></span>
        <b>${esc(plan.name)}</b> <span class="muted">branche ${esc(plan.branch || '?')}</span></label>
      ${blockers}${notes}${content}
    </section>`;
  }

  function render() {
    const todo = plans.filter((p) => p.actions.length);
    if (!plans.length) {
      body.innerHTML = '<p>Aucun projet configuré. <button type="button" class="btn btn-primary" data-open-setup="projects">Ajouter un projet</button></p>';
      return;
    }
    const busy = typeof isRunning !== 'undefined' && isRunning;
    body.innerHTML = `
      ${busy ? '<div class="su-alert su-warn"><p>Un cycle est en cours : attends sa fin pour lancer la fin de journée.</p></div>' : ''}
      ${plans.map(renderPlan).join('')}
      <div class="wu-footer">
        <label class="su-inline"><input type="checkbox" id="wu-shutdown"> Éteindre le PC à la fin</label>
        <p id="wu-error" class="flag-bad" role="alert" hidden></p>
        <div class="su-actions">
          <button type="submit" class="btn btn-primary" ${todo.length && !busy ? '' : 'disabled'}>${todo.length ? `Tout faire (${todo.length} projet${todo.length > 1 ? 's' : ''})` : 'Tout est à jour'}</button>
          <button type="button" class="btn" data-reload>Réanalyser</button>
        </div>
        <small class="muted">Le suivi s’affiche comme pour un cycle ; « Arrêter après l’étape » stoppe après le projet en cours.</small>
      </div>`;
  }

  async function load() {
    body.innerHTML = '<p class="muted" role="status">Analyse de tes projets (GitHub, script, modifications, production)…</p>';
    try {
      const res = await fetch('/api/wrapup');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analyse impossible.');
      plans = data.plans || [];
      render();
    } catch (err) {
      body.innerHTML = `<div class="su-alert su-bad"><p>${esc(err.message)}</p></div><button type="button" class="btn" data-reload>Réessayer</button>`;
    }
  }

  opener.addEventListener('click', () => {
    if (!modal.open) modal.showModal();
    load();
  });
  modal.querySelector('[data-close]').addEventListener('click', () => modal.close());
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-reload]')) load();
    if (e.target.closest('[data-open-setup]')) modal.close();
  });

  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = body.querySelector('#wu-error');
    const pick = (sel) => body.querySelector(sel);
    const chosen = plans.filter((p) => p.actions.length && pick(`[data-include="${CSS.escape(p.id)}"]`)?.checked);
    if (!chosen.length) {
      error.textContent = 'Coche au moins un projet.';
      error.hidden = false;
      return;
    }
    const projects = chosen.map((p) => {
      const commit = p.actions.find((a) => a.id === 'commit');
      const deploy = p.actions.find((a) => a.id === 'deploy');
      return {
        id: p.id,
        commit: Boolean(commit && pick(`[data-commit="${CSS.escape(p.id)}"]`)?.checked),
        message: commit ? pick(`[data-message="${CSS.escape(p.id)}"]`)?.value : '',
        fingerprint: commit?.fingerprint || '',
        deploy: Boolean(deploy && pick(`[data-deploy="${CSS.escape(p.id)}"]`)?.checked),
        version: pick(`[data-version="${CSS.escape(p.id)}"]`)?.value || '',
      };
    });
    const bad = projects.find((p) => p.deploy && pick(`[data-version="${CSS.escape(p.id)}"]`) && !/^\d+\.\d+\.\d+$/.test(p.version.trim()));
    if (bad) {
      error.textContent = `Version invalide pour ${plans.find((p) => p.id === bad.id).name} : format X.Y.Z, par exemple 1.4.2.`;
      error.hidden = false;
      return;
    }
    const submit = body.querySelector('[type="submit"]');
    const reload = body.querySelector('[data-reload]');
    if (!submit || submit.disabled) return;
    if (reload) reload.disabled = true;
    let res;
    try {
      res = await withButtonLoading(submit, 'Lancement…', () => postJson('/api/wrapup', {
        projects,
        shutdown: pick('#wu-shutdown')?.checked,
      }));
    } finally {
      if (reload) reload.disabled = false;
    }
    if (!res.ok) {
      error.textContent = res.data.error || 'Lancement impossible.';
      error.hidden = false;
      return;
    }
    modal.close();
    document.getElementById('run-panel')?.scrollIntoView({ block: 'nearest' });
    if (typeof refreshStatus === 'function') refreshStatus();
  });
})();
