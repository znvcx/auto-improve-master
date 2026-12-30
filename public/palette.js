/* Recherche universelle (Ctrl K) : chaque action, projet et réglage, avec ce à quoi il sert.
 * Les actions viennent des boutons de la page : une nouvelle fonction y apparaît toute seule. */
(() => {
  const palette = $('palette');
  const input = $('palette-input');
  const list = $('palette-list');
  const opener = $('btn-palette');
  const MAX_RESULTS = 40;
  let enabled = true;
  let settings = null;
  let entries = [];
  let shown = [];
  let active = 0;

  const fold = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’]/g, "'").toLowerCase();
  const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const usable = (el) => el && !el.hidden && !el.disabled && !el.closest('[hidden]');

  function pageEntries() {
    const goals = [...document.querySelectorAll('[data-run-mode]')]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => ({ group: 'Objectif', label: text(el.querySelector('[data-mode-label]')), help: text(el.querySelector('span')), run: () => el.click() }));
    const buttons = [...document.querySelectorAll('#btn-refresh, #btn-wrapup, #btn-new-project, #top-menu .top-menu-item, #bulk-git .top-menu-item')]
      .filter(usable)
      .map((el) => ({ group: el.closest('#bulk-git') ? 'Projets cochés' : 'Action', label: text(el), help: el.title, run: () => el.click() }));
    const help = { group: 'Aide', label: 'Comment ça marche', help: 'Chaque option expliquée, et les messages d’erreur courants', run: () => openSetup('help') };
    const projects = [...projectsEl.querySelectorAll('.project[data-id]')].flatMap((row) => {
      const project = projectsData.find((p) => p.id === row.dataset.id);
      return [...row.querySelectorAll('.row-menu-item')].filter(usable).map((el) => ({
        // La liste se redessine : on retrouve le bouton au moment de l'utiliser.
        group: project?.name ?? '', project: true, label: text(el), help: el.title,
        run: () => projectsEl.querySelector(`[data-id="${CSS.escape(row.dataset.id)}"] .row-menu-item[data-act="${CSS.escape(el.dataset.act)}"]`)?.click(),
      }));
    });
    return [...goals, ...buttons, help, ...projects];
  }

  async function loadSettings() {
    if (settings) return;
    settings = (await window.configSchema?.()) ?? null;
    if (settings && palette.open) refresh();
  }

  function refresh() {
    entries = [
      ...pageEntries(),
      ...(settings ?? []).map((s) => ({ group: 'Réglage', setting: true, label: s.label, help: s.help, run: () => window.openConfig(s.label) })),
    ].map((e) => ({ ...e, name: fold(`${e.label} ${e.group}`), all: fold(`${e.label} ${e.group} ${e.help}`) }));
    render();
  }

  function search(query) {
    // Au singulier : « tests » trouve aussi « test ».
    const words = fold(query).split(/\s+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w));
    // Sans recherche, l'essentiel seulement : ni les réglages, ni les actions de chaque projet.
    if (!words.length) return entries.filter((e) => !e.setting && !e.project);
    const score = (e) => (e.name.startsWith(words[0]) ? 0 : words.every((w) => e.name.includes(w)) ? 1 : 2) + (e.setting ? 0.5 : 0);
    return entries.filter((e) => words.every((w) => e.all.includes(w))).sort((a, b) => score(a) - score(b)).slice(0, MAX_RESULTS);
  }

  function render() {
    shown = search(input.value);
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.innerHTML = shown.map((e, i) => `<li id="palette-${i}" role="option" data-i="${i}" aria-selected="${i === active}">
      <span class="palette-label">${esc(e.label)}</span><span class="palette-group">${esc(e.group)}</span>
      ${e.help ? `<span class="palette-help">${esc(e.help)}</span>` : ''}</li>`).join('')
      || '<li class="empty">Rien ne correspond. Essaie un autre mot : « tests », « quota », « thème »…</li>';
    select(active);
  }

  function select(i) {
    active = i;
    for (const li of list.querySelectorAll('[role="option"]')) li.setAttribute('aria-selected', String(Number(li.dataset.i) === i));
    const li = list.querySelector(`[data-i="${i}"]`);
    li?.scrollIntoView({ block: 'nearest' });
    if (li) input.setAttribute('aria-activedescendant', li.id);
    else input.removeAttribute('aria-activedescendant');
  }

  function open() {
    if (!enabled || document.querySelector('dialog[open]')) return;
    input.value = '';
    active = 0;
    palette.showModal();
    refresh();
    input.focus();
    loadSettings();
  }

  function choose(i) {
    const entry = shown[i];
    if (!entry) return;
    palette.close();
    entry.run();
  }

  opener.addEventListener('click', open);
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && shown.length) {
      e.preventDefault();
      select((active + step + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(active);
    }
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-i]');
    if (li) choose(Number(li.dataset.i));
  });
  palette.addEventListener('click', (e) => { if (e.target === palette) palette.close(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && enabled) {
      e.preventDefault();
      if (palette.open) palette.close();
      else open();
    }
  });
  if (/Mac|iPhone|iPad/.test(navigator.platform)) opener.querySelector('kbd').textContent = '⌘ K';

  window.applyPaletteConfig = (values) => {
    enabled = values['features.commandPalette'] !== false;
    opener.hidden = !enabled;
  };
})();
