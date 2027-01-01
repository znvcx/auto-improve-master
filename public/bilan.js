/* Bilan d'AIM : ce qui marche, ce qui échoue et pourquoi, tous projets confondus. Chargé après app.js. */
(() => {
  const modal = $('bilan-modal');
  const body = $('bilan-body');
  const button = $('btn-bilan');
  const label = button.textContent;
  const s = (n) => (n > 1 ? 's' : '');
  const pct = (n, total) => (total ? `${Math.round((100 * n) / total)} %` : '0 %');
  const millions = (n) => `${(n / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M`;
  const day = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  let current = null;

  const waiting = (data) => data.causes.filter((c) => c.recurrente).length;
  function renderBadge(data) {
    const n = waiting(data);
    button.textContent = n ? `${label} (${n})` : label;
  }

  function causeCard(c) {
    const d = c.diagnostic && !(c.regleLe && c.diagnostic.date < c.regleLe) ? c.diagnostic : null;
    const times = c.regleLe ? c.depuisReglage : c.nombre;
    const facts = [
      c.projets.join(', '),
      `${c.semaine} cette semaine${c.semainePrecedente === null ? '' : `, ${c.semainePrecedente} la semaine d’avant`}`,
      c.jetonsPerdus ? `${millions(c.jetonsPerdus)} tokens perdus` : '',
      c.regleLe ? `marqué réglé le ${day(c.regleLe)}, ${c.depuisReglage ? `revenu ${c.depuisReglage} fois` : 'pas revenu depuis'}` : '',
    ].filter(Boolean).join(' · ');
    return `<article class="card">
      <div class="card-line"><strong>${esc(c.titre)}</strong><span class="${c.recurrente ? 'bad' : ''}">${times} fois</span></div>
      <p class="muted">${esc(facts)}</p>
      ${d ? `<p>${esc(d.explication)}</p>
        ${d.proposition ? `<p><b>Correction proposée :</b> ${esc(d.proposition)}</p>` : ''}
        ${d.affaiblit ? '<p class="flag-warn">Cette proposition rend un contrôle moins sévère : à éviter sans bonne raison.</p>' : ''}
        <p class="muted">${esc([`Confiance ${d.confiance}`, ...d.fichiers, `${d.moteur}, le ${day(d.date)}`].join(' · '))}</p>` : ''}
      ${c.recurrente || c.regleLe ? `<div class="card-actions"><button type="button" class="btn btn-sm" data-cause="${esc(c.cle)}" data-regle="${c.recurrente ? '1' : '0'}">${c.recurrente ? 'Marquer comme réglé' : 'Rouvrir'}</button></div>` : ''}
    </article>`;
  }

  function table(title, rows) {
    if (!rows.length) return '';
    return `<h3>${title}</h3>${rows.map((r) => `<div class="net-row bilan-row"><span>${esc(r.nom)}</span><span class="net-track" aria-hidden="true"><i style="width:${Math.round((100 * r.commits) / r.passes)}%"></i></span><b>${pct(r.commits, r.passes)}</b><span class="muted">${r.commits} réussie${s(r.commits)} sur ${r.passes}${r.rien ? `, ${r.rien} sans rien à faire` : ''}</span></div>`).join('')}`;
  }

  function render(data, error = '') {
    current = data;
    renderBadge(data);
    $('bilan-period').textContent = `Les ${data.jours} derniers jours, tous projets confondus`;
    const t = data.total;
    if (!t.passes) {
      body.innerHTML = '<p class="empty">Pas encore de passe sur cette période. Lance un cycle, puis reviens ici.</p>';
      return;
    }
    const active = data.causes.filter((c) => c.recurrente);
    const settled = data.causes.filter((c) => !c.recurrente && c.regleLe);
    const rare = data.causes.filter((c) => !c.recurrente && !c.regleLe);
    const explain = data.diagnosticEnCours
      ? '<p class="muted" role="status">L’IA étudie les échecs qui reviennent. Cela peut prendre quelques minutes.</p>'
      : data.aExpliquer ? `<p><button type="button" class="btn btn-primary" data-explain>Expliquer ${data.aExpliquer > 1 ? `ces ${data.aExpliquer} causes` : 'cette cause'} avec l’IA</button></p>` : '';
    const cures = data.cures.map((c) => `<article class="card">
      <div class="card-line"><strong>${esc(c.projet)}</strong><span>${esc(day(c.fin))}</span></div>
      <p>${c.corriges} défaut${s(c.corriges)} corrigé${s(c.corriges)}, ${c.restants} à traiter.${c.avant?.essayes && c.apres?.essayes ? ` Bugs injectés attrapés par les tests : ${pct(c.avant.attrapes, c.avant.essayes)} avant, ${pct(c.apres.attrapes, c.apres.essayes)} après.` : ''}</p>
      ${c.fragile ? `<p class="muted">Note peu fiable : ${c.apres.essayes} bug${s(c.apres.essayes)} essayé${s(c.apres.essayes)} seulement.</p>` : ''}
    </article>`).join('');
    body.innerHTML = `<p class="cure-lead"><b>${t.commits} passe${s(t.commits)} réussie${s(t.commits)} sur ${t.passes}</b>, ${t.echecs} échec${s(t.echecs)}, ${t.rien} sans rien à faire. ${t.approximatif ? 'Environ ' : ''}${pct(t.jetonsPerdus, t.jetons)} des tokens ont servi à des passes perdues.</p>
      ${t.approximatif ? '<p class="muted">Estimation : les passes anciennes comptent les tokens différemment selon le moteur.</p>' : ''}
      ${error ? `<p class="flag-bad" role="alert">${esc(error)}</p>` : ''}
      <h3>Échecs qui reviennent (${active.length})</h3>${explain}
      ${active.length ? active.map(causeCard).join('') : '<p class="muted">Aucune cause ne se répète.</p>'}
      ${settled.length ? `<h3>Réglés, sous surveillance</h3>${settled.map(causeCard).join('')}` : ''}
      ${table('Par type de passe', data.types)}${table('Par moteur', data.moteurs)}
      ${cures ? `<h3>Dernières Cures</h3>${cures}` : ''}
      ${rare.length ? `<h3>Échecs isolés</h3>${rare.map(causeCard).join('')}` : ''}`;
  }

  async function load() {
    const res = await fetch('/api/bilan').catch(() => null);
    const data = await res?.json().catch(() => null);
    return res?.ok && data ? { data } : { error: data?.error || 'Bilan illisible.' };
  }

  async function open() {
    body.innerHTML = '<p class="empty">Lecture…</p>';
    modal.showModal();
    const { data, error } = await load();
    if (data) render(data);
    else body.innerHTML = `<p class="empty">${esc(error)}</p>`;
  }

  body.addEventListener('click', async (e) => {
    const explain = e.target.closest('[data-explain]');
    const cause = e.target.closest('[data-cause]');
    if (!explain && !cause) return;
    if (explain) render({ ...current, diagnosticEnCours: true });
    else cause.disabled = true;
    const before = current;
    const { ok, data } = explain
      ? await postJson('/api/bilan/diagnostic', {})
      : await postJson('/api/bilan/regler', { cle: cause.dataset.cause, regle: cause.dataset.regle === '1' });
    if (ok) render(data);
    else render({ ...before, diagnosticEnCours: false }, data.error || 'Action impossible.');
  });

  button.addEventListener('click', open);
  modal.querySelector('[data-close]').addEventListener('click', () => modal.close());
  load().then(({ data }) => { if (data) renderBadge(data); });
})();
