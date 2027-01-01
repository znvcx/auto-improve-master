/* Vitrine : les projets montrés, leurs captures à comparer, la page et sa mise en ligne. */
(() => {
  const modal = document.getElementById('vitrine-modal');
  const body = document.getElementById('vitrine-body');
  const nav = document.getElementById('vitrine-nav');
  const opener = document.getElementById('btn-vitrine');
  const TABS = [['items', 'Projets'], ['page', 'La page'], ['publish', 'Mise en ligne']];
  let data = null; // réponse de /api/vitrine
  let tab = 'items';
  let editing = null; // projet en cours de modification (copie), ou null
  let message = null; // { text, bad }

  const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const pick = (sel) => body.querySelector(sel);
  const stateOf = (id) => data.items.find((i) => i.id === id) || {};
  // Avec un jeton d'administration, le serveur donne une clé qui ouvre l'aperçu et les images en lecture seule.
  const previewUrl = () => (data?.cle ? `/vitrine/~${data.cle}/` : '/vitrine/');
  const shotUrl = (id, v, suffix = '') => `${previewUrl()}assets/shots/${encodeURIComponent(id)}${suffix}.webp?v=${v}`;
  const isStale = (item, st) => item.visible && item.capture.mode === 'auto' && !st.pending && (!st.shot || st.commits > 0);

  function field(label, input, help = '') {
    return `<label class="su-field"><span class="su-label">${label}</span>${input}${help ? `<small class="muted">${help}</small>` : ''}</label>`;
  }
  const text = (name, value, attrs = '') => `<input type="text" name="${name}" value="${esc(value)}" ${attrs}>`;
  const check = (name, on, label) => `<label class="su-inline"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`;

  /* ---------- Projets ---------- */

  function statusLine(item, st) {
    if (st.pending) return '<span class="vi-new">Nouvelle capture à valider</span>';
    if (!st.shot) return item.capture.mode === 'auto' ? 'Pas encore de capture' : '<span class="flag-bad">Image à ajouter : ce projet n’apparaît pas encore sur la page</span>';
    if (item.capture.mode === 'manual') return 'Image choisie à la main';
    if (st.projectMissing) return 'Projet absent d’AIM : évolution non suivie';
    if (st.commits > 0) return `<span class="vi-new">${plural(st.commits, 'commit')} depuis la dernière capture</span>`;
    return st.commits === 0 ? 'Capture à jour' : 'Capture jamais refaite par AIM';
  }

  function renderPending(item, st) {
    const figure = (title, url, phone) => `<figure><figcaption>${title}</figcaption>${url
      ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${title} de ${esc(item.name)}" class="vi-desk"></a>${phone ? `<a href="${phone}" target="_blank" rel="noopener"><img src="${phone}" alt="" class="vi-phone"></a>` : ''}`
      : '<p class="muted">Aucune image</p>'}</figure>`;
    const next = (kind, v) => `/api/vitrine/pending/${encodeURIComponent(item.id)}/${kind}.webp?v=${v}${data.cle ? `&cle=${data.cle}` : ''}`;
    return `<div class="vi-compare">
      ${figure('Actuelle', st.shot && shotUrl(item.id, st.shot), item.phone && st.phone && shotUrl(item.id, st.phone, '-m'))}
      ${figure('Nouvelle', next('desk', st.pending.shot), st.pending.phone && next('phone', st.pending.phone))}
      <div class="su-actions">
        <button type="button" class="btn btn-primary" data-use="${esc(item.id)}">Utiliser la nouvelle</button>
        <button type="button" class="btn" data-keep="${esc(item.id)}">${st.shot ? 'Garder l’actuelle' : 'Jeter'}</button>
        <small class="muted">Vérifie qu’aucune donnée privée n’apparaît : la page est publique.</small>
      </div>
    </div>`;
  }

  function renderItem(item, i, all) {
    const st = stateOf(item.id);
    const auto = item.capture.mode === 'auto';
    return `<li class="vi-item ${item.visible ? '' : 'is-hidden'}" style="--accent-project:${esc(item.color)}">
      <div class="vi-row">
        <input type="checkbox" data-shoot="${esc(item.id)}" aria-label="Refaire la capture de ${esc(item.name)}" ${auto ? '' : 'disabled'} ${isStale(item, st) ? 'checked' : ''}>
        ${st.shot ? `<img class="vi-thumb" src="${shotUrl(item.id, st.shot)}" alt="">` : '<span class="vi-thumb"></span>'}
        <div class="vi-main"><b>${esc(item.name)}</b><small class="muted">${item.visible ? '' : 'Masqué. '}${statusLine(item, st)}</small></div>
        <div class="su-row-actions">
          <button type="button" class="btn btn-sm btn-quiet" data-move="${i}" data-by="-1" aria-label="Monter ${esc(item.name)}" ${i ? '' : 'disabled'}>↑</button>
          <button type="button" class="btn btn-sm btn-quiet" data-move="${i}" data-by="1" aria-label="Descendre ${esc(item.name)}" ${i < all.length - 1 ? '' : 'disabled'}>↓</button>
          <button type="button" class="btn btn-sm" data-edit="${esc(item.id)}">Modifier</button>
        </div>
      </div>
      ${st.pending ? renderPending(item, st) : ''}
    </li>`;
  }

  function renderItems() {
    const { items } = data.config;
    const add = `<div class="su-actions vi-add">
      ${data.available.map((p) => `<button type="button" class="btn btn-sm" data-add="${esc(p.id)}">+ ${esc(p.name)}</button>`).join('')}
      <button type="button" class="btn btn-sm btn-quiet" data-add="">+ Autre projet</button></div>`;
    return `${data.browser ? '' : '<div class="su-alert su-warn"><p>Aucun navigateur trouvé pour les captures. Installe Chrome, Edge ou Chromium, ou indique son chemin dans Menu › Paramètres › Vitrine.</p></div>'}
      ${items.length ? `<ul class="su-list">${items.map(renderItem).join('')}</ul>` : `<div class="su-empty"><b>Ta vitrine est vide</b>
        <p class="muted">Ajoute les projets à montrer. AIM photographie leurs écrans et fabrique une page web prête à mettre en ligne.</p></div>`}
      ${data.available.length ? '<h3 class="vi-sub">Projets d’AIM absents de la vitrine</h3>' : ''}${add}`;
  }

  const STEPS_HELP = `Une action par ligne, faite avant la photo :<br>
    <code>écrire E-mail = demo@exemple.org</code> · <code>cliquer Se connecter</code> · <code>attendre Bienvenue</code> · <code>attendre 2</code> (secondes) · <code>défiler 300</code> · <code>aller /carte</code> · <code>touche Enter</code> · <code>masquer .bandeau</code><br>
    « ordinateur: » ou « téléphone: » en début de ligne limite l’action à ce format. <code>css:</code> vise un élément précis : <code>cliquer css:#menu</code>.`;

  function renderEditor() {
    const it = editing;
    const c = it.capture;
    const canAsk = data.available.some((p) => p.id === it.projectId) || (it.projectId && !stateOf(it.id).projectMissing);
    return `<div class="su-head"><h3>${it.isNew ? 'Ajouter à la vitrine' : esc(it.name)}</h3><button type="button" class="btn btn-sm" data-cancel>Retour</button></div>
      <div class="su-section su-grid">
        ${field('Nom', text('name', it.name, 'required maxlength="60"'))}
        ${field('Adresse ouverte au clic', text('url', it.url, 'required placeholder="https://…"'))}
        ${field('Texte du bouton', text('openLabel', it.openLabel || '', `maxlength="60" placeholder="${esc(data.config.site.openLabel)}"`), 'Facultatif : remplace le texte général pour ce projet.')}
      </div>
      <div class="su-section">
        ${field('Accroche', `<textarea name="text" rows="3" maxlength="600">${esc(it.text)}</textarea>`, 'Une phrase, toujours visible : ce que le projet change pour le visiteur.')}
        ${field('Explication', `<textarea name="details" rows="7" maxlength="1500">${esc(it.details || '')}</textarea>`, 'Le problème réglé, le fonctionnement, l’intérêt. Une ligne vide sépare deux paragraphes. Sur téléphone, ce texte s’ouvre avec « En savoir plus ».')}
        ${canAsk ? '<div class="su-actions"><button type="button" class="btn btn-sm" data-suggest>Proposer un texte avec l’IA</button><small class="muted">L’IA sélectionnée lit le projet, sans rien y modifier.</small></div>' : ''}
        ${field('Autres liens', `<textarea name="links" rows="2" placeholder="Code source = https://github.com/…">${esc(it.links.map((l) => `${l.label} = ${l.url}`).join('\n'))}</textarea>`, 'Un par ligne, quatre au plus.')}
        ${check('openSource', it.openSource, 'Projet open source')}
        ${check('visible', it.visible, 'Montrer sur la page')}
      </div>
      <div class="su-section">
        <span class="su-label">Image</span>
        <div class="su-radios">
          <label class="su-radio"><input type="radio" name="mode" value="auto" ${c.mode === 'auto' ? 'checked' : ''}><span><b>Capture automatique</b><small class="muted">AIM ouvre la page dans un navigateur vierge et la photographie.</small></span></label>
          <label class="su-radio"><input type="radio" name="mode" value="manual" ${c.mode === 'manual' ? 'checked' : ''}><span><b>Image choisie à la main</b><small class="muted">AIM n’y touche jamais. Pour un écran difficile à mettre en scène.</small></span></label>
        </div>
        <div data-when="auto" class="su-form" ${c.mode === 'auto' ? '' : 'hidden'}>
          ${field('Page à photographier', text('capUrl', c.url, 'placeholder="Vide : l’adresse ouverte au clic"'))}
          ${it.projectId ? field('Commande de démonstration', text('start', c.start, 'placeholder="npm run demo"'), 'Facultatif. Lancée dans le dossier du projet, puis arrêtée. Indique alors ci-dessus son adresse locale, par exemple http://127.0.0.1:3000.') : ''}
          ${field('Étapes avant la photo', `<textarea name="steps" rows="5" class="vi-mono" spellcheck="false">${esc(c.steps)}</textarea>`, STEPS_HELP)}
          <div class="su-alert su-warn"><p>Utilise un compte de démonstration, jamais le tien : ces étapes sont gardées en clair sur ce PC et la capture sera publique.</p></div>
          <div class="su-grid">${field('Largeur du grand écran (px)', `<input type="number" name="width" min="1000" max="1920" value="${c.width || ''}" placeholder="Réglage général">`)}
          <div class="su-checks">${check('dark', c.dark, 'Demander le thème sombre')}</div></div>
        </div>
        <div data-when="manual" class="su-grid" ${c.mode === 'manual' ? '' : 'hidden'}>
          ${field('Grand écran', '<input type="file" name="desk" accept="image/*">', 'Format 16:10, 1440 × 900 ou plus. L’image est recadrée depuis le haut.')}
          ${field('Téléphone (facultatif)', '<input type="file" name="phoneFile" accept="image/*">', 'Format portrait, 540 × 1169 ou plus.')}
        </div>
      </div>
      <div class="su-section">
        ${field('Description de l’image', text('alt', it.alt, 'maxlength="300"'), 'Lue aux personnes qui ne voient pas la capture.')}
        <div class="su-checks">${check('phone', it.phone, 'Montrer aussi le téléphone')}${check('phoneLeft', it.phoneSide === 'left', 'Placer le téléphone à gauche, s’il cache l’essentiel')}</div>
        ${field('Couleur d’ambiance', `<input type="color" name="color" value="${esc(it.color)}">`)}
      </div>
      <div class="su-actions">
        <button type="submit" class="btn btn-primary">Enregistrer</button>
        ${it.isNew ? '' : '<button type="button" class="btn btn-danger-quiet" data-remove>Retirer de la vitrine</button>'}
      </div>`;
  }

  /* ---------- La page et sa mise en ligne ---------- */

  function renderPage() {
    const s = data.config.site;
    return `<div class="su-section su-grid">
        ${field('Nom du site', text('title', s.title, 'maxlength="60" required'))}
        ${field('Adresse publique', text('siteUrl', s.url, 'placeholder="https://exemple.org/"'))}
      </div>
      <div class="su-section">
        ${field('Grand titre', text('headline', s.headline, 'maxlength="160"'), '<code>{nombre}</code> et <code>{libres}</code> se remplacent seuls par le nombre de projets et de projets open source.')}
        ${field('Ta démarche', `<textarea name="about" rows="6" maxlength="900">${esc(s.about || '')}</textarea>`, 'Facultatif, affiché sur l’accueil. Une ligne vide sépare deux paragraphes. <code>{passes}</code> et <code>{ameliorations}</code> : le total de tous les projets montrés.')}
        ${field('Signature des projets', text('workLine', s.workLine || '', 'maxlength="160" placeholder="Entretenu par AIM : {passes} passages, {ameliorations} améliorations retenues"'), 'Facultatif, sous chaque projet suivi par AIM, avec ses propres chiffres.')}
        ${field('Bouton de l’accueil', text('enterLabel', s.enterLabel, 'maxlength="40"'))}
        ${field('Titre de la vue d’ensemble', text('wallTitle', s.wallTitle, 'maxlength="80"'))}
        ${field('Phrase de la vue d’ensemble', text('intro', s.intro, 'maxlength="240"'))}
        ${field('Description pour les moteurs de recherche', text('description', s.description, 'maxlength="300" placeholder="Vide : la liste des projets"'))}
      </div>
      <div class="su-section su-grid">
        ${field('Bouton principal', text('openLabel', s.openLabel, 'maxlength="40"'), '<code>{nom}</code> = le nom du projet.')}
        ${field('Langue', text('lang', s.lang, 'maxlength="5" size="6"'), 'fr, fr-CH, en…')}
        ${field('Lien en haut à droite', text('linkLabel', s.link?.label || '', 'maxlength="40" placeholder="GitHub"'))}
        ${field('Adresse de ce lien', text('linkUrl', s.link?.url || '', 'placeholder="https://github.com/…"'))}
      </div>
      <div class="su-section">
        ${field('Dossier du site sur ce PC', text('dir', s.dir, 'class="vi-mono" placeholder="~/sites/ma-vitrine"'), 'AIM y écrit <code>index.html</code> et <code>assets/</code>, rien d’autre. Pour adapter le style, crée <code>assets/perso.css</code> : il n’est jamais écrasé.')}
        ${data.foreign ? `<div class="su-alert su-warn"><p>Ce dossier contient déjà une page qui ne vient pas d’AIM.</p>${check('adopt', s.adopt, 'Remplacer la page existante (une copie est gardée)')}</div>` : ''}
      </div>
      <div class="su-actions"><button type="submit" class="btn btn-primary">Enregistrer</button></div>`;
  }

  const TYPES = [
    ['none', 'Je m’en occupe', 'AIM prépare le dossier, tu l’envoies comme tu veux.'],
    ['ssh', 'Mon serveur (SSH)', 'Copie les fichiers dans un dossier de ton serveur. Convient à YunoHost.'],
    ['git', 'Un dépôt git', 'Commit et push : GitHub Pages, Netlify, Cloudflare Pages…'],
    ['command', 'Une commande', 'rsync, lftp, wrangler… lancée dans le dossier du site.'],
  ];

  function renderPublish() {
    const p = data.config.publish;
    const when = (type, html) => `<div data-when="${type}" class="su-form" ${p.type === type ? '' : 'hidden'}>${html}</div>`;
    return `<div class="su-section"><span class="su-label">Comment envoyer la page ?</span>
        <div class="su-radios">${TYPES.map(([id, title, help]) => `<label class="su-radio"><input type="radio" name="type" value="${id}" ${p.type === id ? 'checked' : ''}><span><b>${title}</b><small class="muted">${help}</small></span></label>`).join('')}</div>
      </div>
      ${when('ssh', `<div class="su-grid">${field('Serveur', text('sshHost', p.sshHost, 'placeholder="mon-serveur"'), 'Nom défini dans ~/.ssh/config, ou utilisateur@adresse. La connexion se fait par clé, sans mot de passe.')}
        ${field('Dossier du serveur', text('sshPath', p.sshPath, 'class="vi-mono" placeholder="/var/www/mon-site"'), 'Il doit exister. AIM n’y efface rien.')}</div>
        ${check('sudo', p.sudo, 'Écrire avec sudo (sans mot de passe), si le dossier appartient à un autre compte')}
        <div class="su-actions"><button type="button" class="btn btn-sm" data-test>Tester la connexion</button><small id="vi-test" class="muted" role="status">Le test n’écrit rien.</small></div>`)}
      ${when('git', field('Branche', text('branch', p.branch), 'Le dossier du site doit être un dépôt git, sur cette branche. Seuls les fichiers de la page sont commités.'))}
      ${when('command', field('Commande', text('command', p.command, 'class="vi-mono" placeholder="rsync -a index.html assets moi@serveur:/var/www/site/"')))}
      <div class="su-actions"><button type="submit" class="btn btn-primary">Enregistrer</button></div>`;
  }

  /* ---------- Affichage et actions ---------- */

  function renderFooter() {
    const waiting = data.items.filter((i) => i.pending).length;
    const ready = data.config.items.some((i) => i.visible && stateOf(i.id).shot);
    const label = data.config.publish.type === 'none' ? 'Fabriquer la page' : 'Mettre en ligne';
    return `<div class="wu-footer"><div class="su-actions">
        <button type="button" class="btn" data-capture disabled>Refaire les captures</button>
        ${ready ? `<a class="btn" href="${previewUrl()}" target="_blank" rel="noopener">Aperçu</a>` : ''}
        <button type="button" class="btn btn-primary" data-publish ${ready && !data.busy ? '' : 'disabled'}>${label}</button>
      </div>
      ${data.busy ? '<small class="muted">Une opération est en cours : les boutons reviennent à la fin.</small>' : waiting ? `<small class="muted">${plural(waiting, 'capture')} à valider ci-dessus. Sans réponse, la page garde l’image actuelle.</small>` : ''}</div>`;
  }

  function render() {
    nav.innerHTML = TABS.map(([id, label]) => `<button type="button" data-tab="${id}" ${tab === id ? 'aria-current="step"' : ''}>${label}</button>`).join('');
    const note = message ? `<div class="su-alert ${message.bad ? 'su-bad' : 'su-ok'}" role="${message.bad ? 'alert' : 'status'}"><p>${esc(message.text)}</p></div>` : '';
    const view = editing ? renderEditor() : { items: renderItems, page: renderPage, publish: renderPublish }[tab]();
    body.innerHTML = note + view + (editing || tab !== 'items' ? '' : renderFooter());
    message = null;
    countShots();
  }

  function countShots() {
    const btn = pick('[data-capture]');
    if (!btn) return;
    const n = body.querySelectorAll('[data-shoot]:checked').length;
    btn.disabled = !n || data.busy || !data.browser;
    btn.textContent = n ? `Refaire les captures (${n})` : 'Refaire les captures';
  }

  async function load() {
    if (!data) body.innerHTML = '<p class="muted" role="status">Lecture de la vitrine…</p>';
    try {
      const res = await fetch('/api/vitrine', { headers: adminTokenHeader() });
      const next = await res.json();
      if (!res.ok) throw new Error(next.error || 'Lecture impossible.');
      data = next;
      render();
    } catch (err) {
      body.innerHTML = `<div class="su-alert su-bad"><p>${esc(err.message)}</p></div>`;
    }
  }

  /** Envoie, puis réaffiche ; en cas d'erreur la saisie reste en place. */
  async function send(url, payload, btn, busyLabel, okText) {
    const res = await withButtonLoading(btn, busyLabel, () => postJson(url, payload));
    if (!res.ok) {
      showError(res.data.error);
      return null;
    }
    if (res.data.config) {
      data = res.data;
      message = okText ? { text: okText } : null;
    }
    return res.data;
  }

  function showError(textValue) {
    body.querySelector('.vi-error')?.remove();
    const el = document.createElement('div');
    el.className = 'su-alert su-bad vi-error';
    el.setAttribute('role', 'alert');
    el.innerHTML = `<p>${esc(textValue || 'Opération impossible.')}</p>`;
    body.prepend(el);
    el.scrollIntoView({ block: 'nearest' });
  }

  async function saveConfig(change, btn, okText) {
    const config = copy(data.config);
    change(config);
    const res = await send('/api/vitrine/save', { config }, btn, btn ? 'Enregistrement…' : '', okText);
    return Boolean(res);
  }

  const form = (name) => body.elements[name];
  const val = (name) => form(name)?.value.trim() ?? '';

  function readEditor() {
    const links = val('links').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const at = l.search(/\s*=\s*https?:/);
      if (at < 1) throw new Error(`Lien « ${l} » : écris « Libellé = https://… ».`);
      return { label: l.slice(0, at).trim(), url: l.slice(at).replace(/^\s*=\s*/, '') };
    });
    const { isNew, ...item } = editing;
    return {
      ...item,
      name: val('name'),
      url: val('url'),
      openLabel: val('openLabel'),
      text: val('text'),
      details: val('details'),
      links,
      openSource: form('openSource').checked,
      visible: form('visible').checked,
      alt: val('alt'),
      phone: form('phone').checked,
      phoneSide: form('phoneLeft').checked ? 'left' : 'right',
      color: val('color'),
      capture: { ...item.capture, mode: val('mode'), url: val('capUrl'), start: val('start'), steps: form('steps').value, dark: form('dark').checked, width: Number(val('width')) || 0 },
    };
  }

  /** Recadre l'image depuis le haut et la réduit au format de la vitrine. */
  async function shrink(file, width, height) {
    if (!file) return null;
    let img;
    try { img = await createImageBitmap(file); } catch { throw new Error(`« ${file.name} » n’est pas une image lisible.`); }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const k = Math.max(width / img.width, height / img.height);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (width - img.width * k) / 2, 0, img.width * k, img.height * k);
    return canvas.toDataURL('image/webp', 0.84).split(',')[1];
  }

  async function submitEditor(btn) {
    let item;
    let desk;
    let phone;
    try {
      item = readEditor();
      if (item.capture.mode === 'manual') {
        desk = await shrink(form('desk').files[0], 1440, 900);
        phone = await shrink(form('phoneFile').files[0], 540, 1169);
        if (phone && !desk) throw new Error('Ajoute aussi l’image du grand écran : les deux sont remplacées ensemble.');
      }
    } catch (err) {
      showError(err.message);
      return;
    }
    const ok = await saveConfig((c) => {
      const i = c.items.findIndex((x) => x.id === item.id);
      if (i < 0) c.items.push(item);
      else c.items[i] = item;
    }, btn, `${item.name} est enregistré.`);
    if (!ok) return;
    editing = { ...item };
    if (desk && !await send('/api/vitrine/upload', { id: item.id, desk, phone }, btn, 'Ajout de l’image…', 'Image ajoutée : valide-la ci-dessous.')) return;
    editing = null;
    render();
  }

  async function startRun(url, payload, btn) {
    const res = await send(url, payload, btn, 'Lancement…');
    if (!res) return;
    modal.close();
    document.getElementById('run-panel')?.scrollIntoView({ block: 'nearest' });
  }

  function newId(name) {
    const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'projet';
    const taken = new Set([...data.config.items.map((i) => i.id), 'accueil']);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  const ACTIONS = {
    async add(btn) {
      if (btn.dataset.add) {
        const res = await send('/api/vitrine/draft', { projectId: btn.dataset.add }, btn, 'Lecture…');
        if (!res) return;
        editing = { isNew: true, alt: '', phoneSide: 'right', ...res.item, capture: { url: '', start: '', steps: '', width: 0, ...res.item.capture } };
      } else {
        editing = { isNew: true, id: '', projectId: '', name: '', color: '#2f6fb8', text: '', alt: '', url: '', links: [], openSource: false, visible: true, phone: true, phoneSide: 'right', capture: { mode: 'auto', url: '', start: '', steps: '', dark: true, width: 0 } };
      }
      render();
      form('name').focus();
    },
    edit(btn) {
      editing = copy(data.config.items.find((i) => i.id === btn.dataset.edit));
      render();
      body.scrollTop = 0;
    },
    cancel() { editing = null; render(); },
    async remove(btn) {
      if (!window.confirm(`Retirer « ${editing.name} » de la vitrine ? Ses images restent dans le dossier du site.`)) return;
      if (await saveConfig((c) => { c.items = c.items.filter((i) => i.id !== editing.id); }, btn, 'Projet retiré de la vitrine.')) { editing = null; render(); }
    },
    async move(btn) {
      const from = Number(btn.dataset.move);
      if (await saveConfig((c) => { c.items.splice(from + Number(btn.dataset.by), 0, ...c.items.splice(from, 1)); })) render();
    },
    async use(btn) { if (await send('/api/vitrine/resolve', { id: btn.dataset.use, use: true }, btn, '…')) render(); },
    async keep(btn) { if (await send('/api/vitrine/resolve', { id: btn.dataset.keep, use: false }, btn, '…')) render(); },
    async suggest(btn) {
      const active = POOLS.find((p) => p.key === pool) || POOLS[0];
      const res = await send('/api/vitrine/text', {
        projectId: editing.projectId, id: editing.id, name: val('name'), text: val('text'),
        provider: active.provider, model: modelByPool[active.key] || availableModels.defaults[active.provider],
      }, btn, `Lecture du projet avec ${active.name}…`);
      if (res && editing) form('text').value = res.text;
    },
    async test(btn) {
      const res = await send('/api/vitrine/test', { sshHost: val('sshHost'), sshPath: val('sshPath'), sudo: form('sudo').checked }, btn, 'Test…');
      const line = pick('#vi-test');
      if (!res || !line) return;
      line.textContent = res.message;
      line.className = res.ok ? 'su-ok-text' : 'flag-bad';
    },
    capture(btn) { return startRun('/api/vitrine/capture', { ids: [...body.querySelectorAll('[data-shoot]:checked')].map((c) => c.dataset.shoot) }, btn); },
    publish(btn) {
      const { site, publish } = data.config;
      const where = { ssh: `le serveur ${publish.sshHost} (${publish.sshPath})`, git: `la branche ${publish.branch} du dépôt du site`, command: 'ta commande d’envoi' }[publish.type];
      if (where && !window.confirm(`Publier la vitrine${site.url ? ` ${site.url}` : ''} via ${where} ?`)) return undefined;
      return startRun('/api/vitrine/publish', {}, btn);
    },
  };

  body.addEventListener('click', (e) => {
    const btn = e.target.closest('button[type="button"]');
    if (!btn || btn.disabled) return;
    const action = Object.keys(ACTIONS).find((a) => btn.dataset[a] !== undefined);
    if (action) ACTIONS[action](btn);
  });
  body.addEventListener('change', (e) => {
    if (e.target.dataset.shoot) countShots();
    if (e.target.name === 'mode' || e.target.name === 'type') {
      body.querySelectorAll('[data-when]').forEach((el) => { el.hidden = el.dataset.when !== e.target.value; });
    }
  });
  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = pick('[type="submit"]');
    if (!btn || btn.disabled) return;
    if (editing) {
      if (editing.isNew && !editing.id) editing.id = newId(val('name'));
      await submitEditor(btn);
    } else if (tab === 'page') {
      const ok = await saveConfig((c) => {
        c.site = {
          ...c.site, title: val('title'), url: val('siteUrl'), headline: val('headline'), intro: val('intro'), enterLabel: val('enterLabel'), wallTitle: val('wallTitle'), about: val('about'), workLine: val('workLine'), description: val('description'),
          openLabel: val('openLabel'), lang: val('lang'), link: val('linkUrl') ? { label: val('linkLabel'), url: val('linkUrl') } : null,
          dir: val('dir'), adopt: form('adopt') ? form('adopt').checked : c.site.adopt && val('dir') === c.site.dir,
        };
      }, btn, 'La page est enregistrée.');
      if (ok) render();
    } else {
      const ok = await saveConfig((c) => {
        c.publish = { type: val('type'), sshHost: val('sshHost'), sshPath: val('sshPath'), sudo: form('sudo').checked, branch: val('branch'), command: val('command') };
      }, btn, 'Le mode d’envoi est enregistré.');
      if (ok) render();
    }
  });

  nav.addEventListener('click', (e) => {
    const next = e.target.closest('[data-tab]')?.dataset.tab;
    if (!next || !data) return;
    tab = next;
    editing = null;
    render();
  });
  function open() {
    if (!modal.open) modal.showModal();
    tab = 'items';
    editing = null;
    load();
  }
  opener.addEventListener('click', open);
  modal.querySelector('[data-close]').addEventListener('click', () => modal.close());

  // À la fin des captures, la comparaison s'ouvre d'elle-même, sauf si une autre fenêtre est déjà ouverte.
  document.addEventListener('aim:run-end', (e) => {
    const done = (e.detail?.queue || []).filter((s) => s.kind === 'vitrine');
    if (!done.length) return;
    if (modal.open) load();
    else if (done.some((s) => /à valider/.test(s.detail || '')) && !document.querySelector('dialog[open]')) open();
  });
})();
