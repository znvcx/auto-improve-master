/* Être compté parmi les utilisateurs : la question, seule à l'écran au premier lancement,
 * puis le même choix dans Menu › Participation. */
(() => {
  const modal = $('participation-modal');
  const facts = (s) => `<dl class="participation-facts">
      <div><dt>Logiciel</dt><dd>Auto-Improve Master ${esc(s.version)}</dd></div>
      <div><dt>Numéro de l’installation</dt><dd>tiré au hasard, pour ne pas te compter deux fois</dd></div>
    </dl>`;
  const privacy = '<p class="muted">Comme pour toute connexion, ping.zrx.one voit passer ton adresse IP. Elle n’est pas enregistrée avec ces chiffres. Les totaux sont publics : <a href="https://ping.zrx.one/" target="_blank" rel="noopener noreferrer">les voir</a>.</p>';

  async function read() {
    const res = await fetch('/api/participation');
    if (!res.ok) throw new Error(`Le serveur a répondu ${res.status}.`);
    return res.json();
  }

  /** Relie les boutons de réponse ; `done` reçoit le nouvel état. */
  function onAnswer(done) {
    const buttons = modal.querySelectorAll('[data-answer]');
    for (const b of buttons) b.addEventListener('click', async () => {
      for (const x of buttons) x.disabled = true;
      const { ok, data } = await postJson('/api/participation', { enabled: b.dataset.answer === '1' });
      if (ok) return done(data);
      for (const x of buttons) x.disabled = false;
      modal.querySelector('[role=alert]').textContent = data.error || 'Réponse non enregistrée.';
    });
  }

  function ask(s) {
    modal.classList.add('is-question');
    modal.innerHTML = `<div class="participation-body">
      <h2 id="participation-title" tabindex="-1">Veux-tu être compté parmi les utilisateurs ?</h2>
      <p>AIM est un logiciel libre : personne ne sait combien de gens s’en servent. Avec ton accord, il envoie ceci à ping.zrx.one, une fois par semaine au plus :</p>
      ${facts(s)}
      <p><strong>Ça ne révèle pas grand-chose.</strong> Ni ton nom, ni tes projets, ni leur nombre, ni les IA que tu utilises.</p>
      <p><strong>C’est utile à la communauté.</strong> On voit que l’outil sert vraiment, et quelles versions sont encore installées.</p>
      <p><strong>Tu peux arrêter à tout moment</strong> dans Menu › Participation. Ton installation est alors retirée des chiffres.</p>
      <div class="participation-do"><button type="button" class="btn btn-primary" data-answer="1">Oui, participer</button><button type="button" class="btn" data-answer="0">Non merci</button></div>
      <p role="alert"></p>
      ${privacy}
    </div>`;
    return new Promise((resolve) => {
      // Échap n'est pas une réponse. Le navigateur ferme quand même au second appui : on rouvre.
      const keep = () => modal.showModal();
      modal.addEventListener('close', keep);
      onAnswer(() => {
        modal.removeEventListener('close', keep);
        modal.close();
        modal.classList.remove('is-question');
        resolve();
      });
      modal.showModal();
      $('participation-title').focus();
    });
  }

  function show(s) {
    const last = s.lastSentAt ? `Dernier envoi le ${new Date(s.lastSentAt).toLocaleDateString('fr-FR', { dateStyle: 'long' })}.` : 'Le premier envoi n’est pas encore passé.';
    modal.innerHTML = `<div class="modal-head"><h2 id="participation-title">Participation</h2><button type="button" class="btn btn-sm" data-shut>Fermer</button></div>
      <div class="participation-body">${s.available ? `
        <p role="status"><strong>${s.enabled ? 'Tu es compté parmi les utilisateurs.' : 'Tu n’es pas compté parmi les utilisateurs.'}</strong> ${s.enabled ? last : 'Rien n’est envoyé.'}</p>
        <p>${s.enabled ? 'Voici ce qui part' : 'Si tu participes, voici ce qui partira'}, une fois par semaine au plus :</p>
        ${facts(s)}
        <div class="participation-do"><button type="button" class="btn ${s.enabled ? '' : 'btn-primary'}" data-answer="${s.enabled ? 0 : 1}">${s.enabled ? 'Arrêter de participer' : 'Participer'}</button></div>
        <p role="alert"></p>
        ${privacy}` : '<p>La participation est coupée dans <code>.env</code> (AIM_PING_URL est vide). Rien n’est envoyé.</p>'}</div>`;
    modal.querySelector('[data-shut]').addEventListener('click', () => modal.close());
    onAnswer(show);
  }

  $('btn-participation').addEventListener('click', async () => {
    try {
      show(await read());
      modal.showModal();
    } catch (err) {
      showError(err.message);
    }
  });

  // L'assistant du premier lancement attend cette réponse avant de s'ouvrir.
  window.participationAnswered = read().then((s) => (s.ask ? ask(s) : undefined)).catch(() => {});
})();
