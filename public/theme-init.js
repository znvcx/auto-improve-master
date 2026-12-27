/* Thème de l'interface, chargé dans <head> pour s'appliquer avant le premier affichage.
 * « light » et « dark » sont dans style.css ; tout autre identifiant charge /themes/<id>.css. */
(() => {
  const root = document.documentElement;
  const CHOICE_KEY = 'aim.theme'; // choix fait dans ce navigateur
  const DEFAULT_KEY = 'aim.theme.default'; // dernier thème par défaut reçu du serveur
  const BUILTIN = [{ id: 'light', label: 'Clair' }, { id: 'dark', label: 'Sombre' }];
  const isBuiltin = (id) => BUILTIN.some((t) => t.id === id);
  const isValid = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch { /* non mémorisé */ }
  };

  let wanted = 'system';
  let themes = BUILTIN;

  /** Résout à true quand la feuille du thème est prête, à false si elle est introuvable. */
  function loadSheet(id) {
    if (id === 'system' || isBuiltin(id)) return Promise.resolve(true);
    const known = document.querySelector(`link[data-aim-theme="${id}"]`);
    if (known) return known.aimReady;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `/themes/${id}.css`;
    link.dataset.aimTheme = id;
    link.setAttribute('blocking', 'render'); // évite un premier affichage sans le thème
    link.aimReady = new Promise((resolve) => {
      link.onload = () => resolve(true);
      link.onerror = () => { link.remove(); resolve(false); };
    });
    document.head.append(link);
    return link.aimReady;
  }

  function setAttribute(id) {
    if (id === 'system') delete root.dataset.theme;
    else root.dataset.theme = id;
    document.dispatchEvent(new CustomEvent('aim:theme'));
  }

  /** Affiche un thème sans mémoriser. Un thème supprimé laisse place à celui du système. */
  async function apply(id) {
    const target = id === 'system' || isValid(id) ? id : 'system';
    if (target === wanted) return;
    wanted = target;
    const ok = await loadSheet(target);
    if (wanted !== target) return; // un autre choix est arrivé entre-temps
    if (!ok) wanted = 'system';
    const still = root.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !still && document.visibilityState === 'visible') {
      document.startViewTransition(() => setAttribute(wanted));
    } else setAttribute(wanted);
  }

  /** Thème réellement affiché : « system » est résolu en clair ou sombre. */
  function current() {
    if (wanted !== 'system') return wanted;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  async function refreshList() {
    try {
      const res = await fetch('/api/themes');
      const data = await res.json();
      if (Array.isArray(data.themes) && data.themes.length) {
        themes = data.themes.filter((t) => isValid(t.id));
      }
    } catch { /* serveur injoignable : clair et sombre restent disponibles */ }
  }

  /** Relie un bouton : chaque clic passe au thème suivant et mémorise le choix. */
  function bindButton(button) {
    const sync = () => {
      const id = current();
      button.textContent = `Thème : ${themes.find((t) => t.id === id)?.label || id}`;
    };
    button.title = 'Passer au thème suivant';
    button.addEventListener('click', async () => {
      await refreshList();
      const next = themes[(themes.findIndex((t) => t.id === current()) + 1) % themes.length].id;
      write(CHOICE_KEY, next);
      await apply(next);
    });
    document.addEventListener('aim:theme', sync);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sync);
    sync();
    refreshList().then(sync);
  }

  window.aimTheme = {
    apply,
    bindButton,
    /** Applique le thème par défaut du serveur, sauf choix propre à ce navigateur. */
    applyDefault(id) {
      write(DEFAULT_KEY, id);
      return apply(read(CHOICE_KEY) || id);
    },
    forgetChoice() { write(CHOICE_KEY, null); },
  };

  // Démarrage : l'attribut est posé tout de suite, la feuille du thème bloque le rendu le temps de charger.
  const first = read(CHOICE_KEY) || read(DEFAULT_KEY);
  if (isValid(first) && first !== 'system') {
    wanted = first;
    root.dataset.theme = first;
    loadSheet(first).then((ok) => {
      if (!ok && wanted === first) { wanted = 'system'; setAttribute('system'); }
    });
  }
})();
