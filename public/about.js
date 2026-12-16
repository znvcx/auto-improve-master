(() => {
  const root = document.documentElement;
  const btnTheme = document.getElementById('btn-theme');
  btnTheme.addEventListener('click', () => {
    const dark = root.dataset.theme
      ? root.dataset.theme === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('aim.theme', root.dataset.theme); } catch {}
  });

  const faqBtn = document.getElementById('faq-toggle-all');
  const faqs = [...document.querySelectorAll('.about-faq')];
  const syncFaqLabel = () => {
    const allOpen = faqs.length > 0 && faqs.every((d) => d.open);
    faqBtn.textContent = allOpen ? 'Tout replier' : 'Tout déplier';
  };
  faqBtn.addEventListener('click', () => {
    const shouldOpen = !faqs.every((d) => d.open);
    for (const d of faqs) d.open = shouldOpen;
    syncFaqLabel();
  });
  for (const d of faqs) d.addEventListener('toggle', syncFaqLabel);

  const tocLinks = [...document.querySelectorAll('.about-toc a[href^="#"]')];
  const sections = tocLinks
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);
  if ('IntersectionObserver' in window && sections.length) {
    const setActive = (id) => {
      for (const a of tocLinks) {
        if (a.getAttribute('href') === `#${id}`) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      }
    };
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.find((e) => e.isIntersecting);
      if (visible) setActive(visible.target.id);
    }, { rootMargin: '-15% 0px -70% 0px', threshold: 0 });
    for (const s of sections) observer.observe(s);
  }
})();
