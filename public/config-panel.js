/* Panneau de configuration dynamique (Admin) : schéma unique, prévisualisation brouillon,
 * diff avant/après, restauration, audit/historique et import/export JSON.
 * Chargé après app.js (utilise $, esc). */

(function () {
  const SECRET_MASK = '********';
  const cfgModal = $('config-modal');
  const cfgBtn = $('btn-config');
  const cfgNav = $('cfg-nav');
  const cfgBody = $('cfg-body');
  const cfgSearch = $('cfg-search');
  const cfgStatusPill = $('cfg-status-pill');
  const cfgFeedback = $('cfg-feedback');
  const cfgBtnPreview = $('cfg-btn-preview');
  const cfgBtnDiscard = $('cfg-btn-discard');
  const cfgBtnSave = $('cfg-btn-save');
  const cfgBtnExport = $('cfg-btn-export');
  const cfgBtnImport = $('cfg-btn-import');
  const cfgImportFile = $('cfg-import-file');
  const cfgBtnResetAll = $('cfg-btn-reset-all');
  const cfgInfoBanner = $('app-info-banner');
  const cfgInfoBannerText = $('app-info-banner-text');
  const cfgDocsLink = $('app-docs-link');

  const cfgState = {
    data: null, // réponse GET /api/config
    publicValues: {}, // valeurs publiques actives côté serveur
    draft: {}, // brouillon en cours d'édition
    section: 'appearance', // ou 'history'
    search: '',
    preview: false,
    showDiff: false,
    authRequired: false,
    adminToken: sessionStorage.getItem('aim.adminToken') || '',
    errors: {},
    pendingImport: null, // { payload, diff, unknownKeys }
    defaultsAppliedOnce: false,
  };

  function adminHeaders(extra = {}) {
    const h = { ...extra };
    if (cfgState.adminToken) {
      h['X-Admin-Token'] = cfgState.adminToken;
    }
    return h;
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: adminHeaders(options.headers || {}),
    });
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    return { ok: res.ok, status: res.status, data: json };
  }

  function cloneVal(v) {
    return Array.isArray(v) ? [...v] : v;
  }

  function formatDisplayValue(val, spec) {
    if (spec?.secret) return val ? '•••• (défini)' : '(vide)';
    if (Array.isArray(val)) return val.length ? val.join(', ') : '(vide)';
    if (typeof val === 'boolean') return val ? 'Activé' : 'Désactivé';
    if (val === '' || val === null || val === undefined) return '(vide)';
    return String(val) + (spec?.unit ? ` ${spec.unit}` : '');
  }

  function setFeedback(msg, tone = '') {
    if (!cfgFeedback) return;
    cfgFeedback.textContent = msg || '';
    cfgFeedback.className = `cfg-feedback${tone ? ` ${tone}` : ''}`;
  }

  /* ---------- Application temps réel au DOM (hot-reload client) ---------- */

  function ensureRuntimeStyleEl() {
    let el = document.getElementById('aim-runtime-theme');
    if (!el) {
      el = document.createElement('style');
      el.id = 'aim-runtime-theme';
      document.head.appendChild(el);
    }
    return el;
  }

  function applyPublicConfig(values, { isPreview = false } = {}) {
    if (!values || typeof values !== 'object') return;
    const root = document.documentElement;

    // 1. Thème : le choix fait dans ce navigateur l'emporte, sauf si l'aperçu porte sur un autre thème par défaut
    const defaultTheme = values['appearance.defaultTheme'];
    if (defaultTheme) {
      if (isPreview && defaultTheme !== cfgState.publicValues['appearance.defaultTheme']) window.aimTheme.apply(defaultTheme);
      else window.aimTheme.applyDefault(isPreview ? cfgState.publicValues['appearance.defaultTheme'] : defaultTheme);
    }

    // 2. Disposition, densité & animations
    if (values['appearance.layout']) root.dataset.layout = values['appearance.layout'];
    if (values['appearance.density']) root.dataset.density = values['appearance.density'];
    root.dataset.reduceMotion = values['appearance.reduceMotion'] ? 'true' : 'false';

    // 3. Variables CSS dynamiques (accents, rayon, échelle police)
    const accentLight = values['appearance.accentColor'] || '#2f45d8';
    const accentDark = values['appearance.accentDarkColor'] || '#93a2ff';
    const radius = Number.isFinite(Number(values['appearance.borderRadius'])) ? Number(values['appearance.borderRadius']) : 8;
    const fontScale = Number.isFinite(Number(values['appearance.fontScale'])) ? Number(values['appearance.fontScale']) : 100;
    const safeColor = (c, fb) => (/^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? c : fb);

    ensureRuntimeStyleEl().textContent = `
      :root {
        --accent: ${safeColor(accentLight, '#2f45d8')};
        --accent-phosphore: ${safeColor(values['appearance.accentPhosphoreColor'], '#46e0f5')};
      }
      :root[data-theme="dark"] {
        --accent: ${safeColor(accentDark, '#93a2ff')};
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme]) {
          --accent: ${safeColor(accentDark, '#93a2ff')};
        }
      }
      html { font-size: ${Math.max(85, Math.min(125, fontScale))}%; }
      .btn, .cfg-input, .cfg-select, .cfg-textarea, .cfg-search, .seg, .launch {
        border-radius: ${Math.max(0, Math.min(20, radius))}px;
      }
    `;

    // 4. Contenus & Textes
    if (values['content.appTitle']) document.title = values['content.appTitle'];
    const brandSpan = document.querySelector('.topbar h1 span');
    if (brandSpan && values['content.brandSuffix'] !== undefined) {
      brandSpan.textContent = values['content.brandSuffix'];
    }
    const headline = $('status-headline');
    if (headline && document.getElementById('status-banner')?.classList.contains('status-idle') && values['content.idleHeadline']) {
      headline.textContent = values['content.idleHeadline'];
    }
    if (typeof values['content.deployButtonLabel'] === 'string' && values['content.deployButtonLabel'].trim()) {
      const deployLabel = values['content.deployButtonLabel'].trim();
      window.__deployButtonLabel = deployLabel;
      document.querySelectorAll('[data-act="deploy"]').forEach((btn) => {
        if (!btn.dataset.loading) btn.textContent = deployLabel;
      });
    }
    if (typeof values['content.bypassPipelineLabel'] === 'string' && values['content.bypassPipelineLabel'].trim()) {
      const bypassSpan = $('bypass-pipeline-label');
      if (bypassSpan) bypassSpan.textContent = values['content.bypassPipelineLabel'].trim();
    }
    if (typeof values['content.deploySelectedLabel'] === 'string' && values['content.deploySelectedLabel'].trim()) {
      window.__deploySelectedLabel = values['content.deploySelectedLabel'].trim();
    }
    if (typeof values['features.allowBatchDeploy'] === 'boolean') {
      window.__allowBatchDeploy = values['features.allowBatchDeploy'];
    }
    if (typeof values['content.batchIssueButtonLabel'] === 'string' && values['content.batchIssueButtonLabel'].trim()) {
      window.__batchIssueButtonLabel = values['content.batchIssueButtonLabel'].trim();
    }
    if (typeof values['features.allowBatchIssue'] === 'boolean') {
      window.__allowBatchIssue = values['features.allowBatchIssue'];
    }
    if (typeof values['features.batchIssueRunByDefault'] === 'boolean') {
      window.__batchIssueRunByDefault = values['features.batchIssueRunByDefault'];
    }
    if (Number.isFinite(Number(values['behavior.batchIssueMaxProjects']))) {
      window.__batchIssueMaxProjects = Number(values['behavior.batchIssueMaxProjects']);
    }
    const fixAllIssuesBtn = $('btn-fix-all-issues');
    const fixAllIssuesTooltip = values['content.directIssueFixAllTooltip'];
    window.__commitSelectedLabel = values['content.commitSelectedLabel']?.trim();
    window.__pushSelectedLabel = values['content.pushSelectedLabel']?.trim();
    window.__directIssueFixAll = values['content.directIssueFixAll']?.trim();
    if (fixAllIssuesBtn && typeof fixAllIssuesTooltip === 'string' && fixAllIssuesTooltip.trim()) {
      fixAllIssuesBtn.title = fixAllIssuesTooltip.trim();
    }
    if (!isPreview) {
      window.__allowDirectIssueFix = values['features.allowDirectIssueFix'] !== false;
      window.__allowSkipStep = values['features.allowSkipStep'] !== false;
      window.__skipStepLabel = values['content.skipStepLabel'];
    }
    if (typeof window.updateBulkGit === 'function') window.updateBulkGit();
    if (typeof values['content.deployGithubHelp'] === 'string') {
      window.__deployGithubHelp = values['content.deployGithubHelp'];
      const help = document.querySelector('[data-deploy-github-help]');
      if (help) help.textContent = window.__deployGithubHelp;
    }
    if (cfgInfoBanner && cfgInfoBannerText) {
      const bannerMsg = String(values['content.infoBannerText'] || '').trim();
      cfgInfoBanner.hidden = !bannerMsg;
      cfgInfoBannerText.textContent = bannerMsg;
      cfgInfoBanner.dataset.level = values['content.infoBannerLevel'] || 'info';
    }

    // 5. Feature Flags (visibilité)
    if (typeof applyModelResultsConfig === 'function') applyModelResultsConfig(values, { isPreview });
    if (typeof applyQuotaConfig === 'function') applyQuotaConfig(values);
    const poolsEl = $('pools');
    if (poolsEl && typeof values['features.showNativeTerminals'] === 'boolean') {
      poolsEl.classList.toggle('hide-native-terminals', !values['features.showNativeTerminals']);
    }
    const aboutLinks = document.querySelectorAll('a[href="/about.html"]');
    if (aboutLinks.length && typeof values['features.showAboutLink'] === 'boolean') {
      aboutLinks.forEach((link) => { link.hidden = !values['features.showAboutLink']; });
    }
    const vitrineBtn = $('btn-vitrine');
    if (vitrineBtn && typeof values['features.showVitrine'] === 'boolean') {
      vitrineBtn.hidden = !values['features.showVitrine'];
    }
    const shutdownBtn = $('btn-shutdown-pc');
    if (shutdownBtn && typeof values['features.showShutdownPcButton'] === 'boolean') {
      shutdownBtn.hidden = !values['features.showShutdownPcButton'];
    }
    if (typeof values['features.showDeployButton'] === 'boolean') {
      document.body.classList.toggle('hide-deploy-buttons', !values['features.showDeployButton']);
    }
    if (typeof values['features.showStepSummary'] === 'boolean') {
      document.body.classList.toggle('hide-step-summary', !values['features.showStepSummary']);
    }
    if (typeof values['features.showStepQuotaUsage'] === 'boolean') {
      document.body.classList.toggle('hide-step-quota-usage', !values['features.showStepQuotaUsage']);
    }
    if (typeof values['features.failureAnalysis'] === 'boolean') {
      document.body.classList.toggle('hide-failure-analysis', !values['features.failureAnalysis']);
    }
    if (typeof values['behavior.defaultUntilWindow'] === 'string') {
      window.__defaultUntilWindow = values['behavior.defaultUntilWindow'] === '5h' ? '5h' : '7d';
    }
    if (typeof values['features.showProjectPasses'] === 'boolean') {
      document.body.classList.toggle('hide-project-passes', !values['features.showProjectPasses']);
    }
    if (typeof values['features.showEvolutionChart'] === 'boolean') {
      document.body.classList.toggle('hide-evolution-chart', !values['features.showEvolutionChart']);
    }
    if (typeof values['features.showProjectTitleLink'] === 'boolean') {
      window.__showProjectTitleLink = values['features.showProjectTitleLink'];
      if (typeof renderProjects === 'function') renderProjects();
    }
    if (typeof values['features.showOpenFolderButton'] === 'boolean') {
      document.body.classList.toggle('hide-open-folder-buttons', !values['features.showOpenFolderButton']);
    }
    if (typeof values['content.openFolderButtonLabel'] === 'string' && values['content.openFolderButtonLabel'].trim()) {
      window.__openFolderButtonLabel = values['content.openFolderButtonLabel'].trim();
      document.querySelectorAll('[data-act="open-folder"]').forEach((btn) => {
        btn.textContent = window.__openFolderButtonLabel;
      });
    }
    if (typeof values['content.projectActionsMenuLabel'] === 'string' && values['content.projectActionsMenuLabel'].trim()) {
      window.__projectActionsMenuLabel = values['content.projectActionsMenuLabel'].trim();
      document.querySelectorAll('.row-menu-label').forEach((el) => {
        el.textContent = window.__projectActionsMenuLabel;
      });
    }
    if (typeof values['content.mapButtonLabel'] === 'string' && values['content.mapButtonLabel'].trim()) {
      window.__mapButtonLabel = values['content.mapButtonLabel'].trim();
      document.querySelectorAll('[data-act="map"]').forEach((btn) => {
        btn.textContent = window.__mapButtonLabel;
      });
    }
    if (typeof values['content.passesBadgeLabel'] === 'string' && values['content.passesBadgeLabel'].trim()) {
      const rawLabel = values['content.passesBadgeLabel'].trim();
      window.__passesBadgeLabel = rawLabel;
      document.querySelectorAll('.count-passes').forEach((badge) => {
        const count = Number(badge.dataset.passesCount) || 0;
        const labelEl = badge.querySelector('.count-label');
        if (labelEl) {
          labelEl.textContent = count <= 1 && /s$/i.test(rawLabel) && rawLabel.length > 1
            ? rawLabel.slice(0, -1)
            : rawLabel;
        }
      });
    }
    const newProjectBtn = $('btn-new-project');
    if (newProjectBtn) {
      if (typeof values['features.showNewProjectButton'] === 'boolean') {
        newProjectBtn.hidden = !values['features.showNewProjectButton'];
      }
      if (typeof values['content.newProjectButtonLabel'] === 'string' && values['content.newProjectButtonLabel'].trim()) {
        newProjectBtn.textContent = values['content.newProjectButtonLabel'].trim();
      }
    }
    if (typeof values['behavior.yunohostRepoSuffix'] === 'string' && values['behavior.yunohostRepoSuffix'].trim()) {
      window.__yunohostRepoSuffix = values['behavior.yunohostRepoSuffix'].trim();
    }
    if (typeof values['behavior.yunohostDefaultSshHost'] === 'string') {
      window.__yunohostDefaultSshHost = values['behavior.yunohostDefaultSshHost'].trim();
    }
    // Jamais en aperçu : un brouillon non enregistré ne doit pas retirer la confirmation.
    if (!isPreview && typeof values['behavior.requireConfirmBeforeShutdown'] === 'boolean') {
      window.__requireConfirmBeforeShutdown = values['behavior.requireConfirmBeforeShutdown'];
    }
    const dockAdvanced = $('dock-advanced');
    if (dockAdvanced && typeof values['features.collapseAdvancedOptions'] === 'boolean') {
      if (!values['features.collapseAdvancedOptions']) dockAdvanced.open = true;
    }

    // 6. Lien de documentation personnalisée
    if (cfgDocsLink) {
      const docsUrl = String(values['integrations.customDocsUrl'] || '').trim();
      const valid = /^https?:\/\//i.test(docsUrl);
      cfgDocsLink.hidden = !valid;
      if (valid) cfgDocsLink.href = docsUrl;
    }

    // 7. Valeurs par défaut du formulaire (une seule fois à l'ouverture pour ne pas écraser une saisie en cours)
    if (!cfgState.defaultsAppliedOnce && !isPreview) {
      cfgState.defaultsAppliedOnce = true;
      let storedPrefs = {};
      try { storedPrefs = JSON.parse(localStorage.getItem('aim.prefs')) || {}; } catch { /* ignore */ }
      const setChecked = (id, prefKey, v) => {
        const el = $(id);
        if (el && typeof v === 'boolean' && storedPrefs[prefKey] === undefined) el.checked = v;
      };
      const setNum = (id, prefKey, v) => {
        const el = $(id);
        if (el && Number.isFinite(Number(v)) && storedPrefs[prefKey] === undefined) el.value = String(v);
      };
      setChecked('run-issues', 'runIssues', values['features.defaultRunIssues']);
      setChecked('run-prs', 'runPrs', values['features.defaultRunPrs']);
      setChecked('review', 'review', values['features.defaultReview']);
      setChecked('bypass-pipeline', 'bypassPipeline', values['features.defaultBypassPipeline']);
      setChecked('balance-passes', 'balancePasses', values['features.defaultBalancePasses']);
      setNum('catalog-iterations', 'catalog', values['behavior.defaultCatalogIterations']);
      setNum('max-issues', 'maxIssues', values['behavior.defaultMaxIssues']);
      const autoScrollBtn = $('btn-autoscroll');
      const autoScrollDefault = values['behavior.defaultAutoScroll'];
      // Le clic garde l'état interne d'app.js et le bouton synchronisés.
      if (autoScrollBtn && typeof autoScrollDefault === 'boolean'
        && autoScrollBtn.getAttribute('aria-pressed') !== String(autoScrollDefault)) {
        autoScrollBtn.click();
      }
    }
    if (!isPreview) window.applyRunConfig?.(values);
  }

  async function loadPublicConfig() {
    const { ok, data } = await apiFetch('/api/config/public');
    if (ok && data?.values) {
      cfgState.publicValues = data.values;
      if (!cfgState.preview) applyPublicConfig(data.values);
    }
  }

  /* ---------- Diff & état sale ---------- */

  function getDirtyChanges() {
    if (!cfgState.data) return [];
    const changes = [];
    for (const spec of cfgState.data.schema) {
      const before = cfgState.data.values[spec.key];
      const after = cfgState.draft[spec.key];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      changes.push({ spec, before, after });
    }
    return changes;
  }

  function dirtyCountForSection(sectionId) {
    return getDirtyChanges().filter((c) => c.spec.section === sectionId).length;
  }

  function updateStatusBar() {
    const dirty = getDirtyChanges();
    const count = dirty.length;
    if (cfgStatusPill) {
      if (cfgState.preview) {
        cfgStatusPill.textContent = `Aperçu actif${count ? ` · ${count} modif.` : ''}`;
        cfgStatusPill.className = 'cfg-status-pill is-preview';
      } else if (count > 0) {
        cfgStatusPill.textContent = `${count} modification${count > 1 ? 's' : ''} non enregistrée${count > 1 ? 's' : ''}`;
        cfgStatusPill.className = 'cfg-status-pill is-dirty';
      } else {
        cfgStatusPill.textContent = `À jour (v${cfgState.data?.version ?? 0})`;
        cfgStatusPill.className = 'cfg-status-pill';
      }
    }
    if (cfgBtnSave) {
      cfgBtnSave.disabled = count === 0;
      cfgBtnSave.textContent = count > 0 ? `Enregistrer (${count})` : 'Enregistrer';
    }
    if (cfgBtnDiscard) cfgBtnDiscard.disabled = count === 0;
    if (cfgBtnPreview) {
      cfgBtnPreview.setAttribute('aria-pressed', cfgState.preview ? 'true' : 'false');
      cfgBtnPreview.textContent = cfgState.preview ? 'Quitter l’aperçu' : 'Prévisualiser';
    }
  }

  /* ---------- Rendu ---------- */

  function renderNav() {
    if (!cfgNav || !cfgState.data) return;
    const q = cfgState.search.trim().toLowerCase();
    const matchCount = (secId) => cfgState.data.schema.filter((s) => {
      if (s.section !== secId) return false;
      if (!q) return true;
      return `${s.label} ${s.help} ${s.group} ${s.key}`.toLowerCase().includes(q);
    }).length;

    const sectionBtns = cfgState.data.sections.map((sec) => {
      const dirty = dirtyCountForSection(sec.id);
      const matches = q ? matchCount(sec.id) : 0;
      return `<button type="button" class="cfg-nav-btn" data-cfg-sec="${esc(sec.id)}" aria-current="${cfgState.section === sec.id}">
        <span class="cfg-nav-label"><span>${esc(sec.label)}</span></span>
        ${dirty ? `<span class="cfg-nav-badge" title="${dirty} modification(s)">${dirty}</span>` : (q ? `<span class="muted">${matches}</span>` : '')}
      </button>`;
    }).join('');

    const histCount = (cfgState.data.history || []).length;
    cfgNav.innerHTML = `${sectionBtns}
      <div class="cfg-nav-sep" role="separator"></div>
      <button type="button" class="cfg-nav-btn" data-cfg-sec="history" aria-current="${cfgState.section === 'history'}">
        <span class="cfg-nav-label"><span>Historique & Audit</span></span>
        <span class="muted">${histCount}</span>
      </button>`;
  }

  function renderControl(spec, value) {
    const k = esc(spec.key);
    const id = `cfg-f-${spec.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    if (spec.secret) {
      const secretState = cfgState.data?.secrets?.[spec.key];
      const hint = secretState?.set ? `Défini (${secretState.hint})` : 'Non défini';
      const displayVal = value === SECRET_MASK ? '' : String(value ?? '');
      return `<input id="${id}" class="cfg-input" type="password" autocomplete="new-password" data-cfg-key="${k}" value="${esc(displayVal)}" placeholder="${esc(spec.placeholder || hint)}">
        <small class="muted">Statut actuel : ${esc(hint)}${secretState?.set ? ' — laisser vide pour conserver.' : ''}</small>`;
    }
    switch (spec.type) {
      case 'boolean':
        return `<label class="switch"><input id="${id}" type="checkbox" data-cfg-key="${k}" ${value ? 'checked' : ''}><span>${value ? 'Activé' : 'Désactivé'}</span></label>`;
      case 'color':
        return `<div class="cfg-color-row">
          <input type="color" data-cfg-key="${k}" data-cfg-color-picker value="${esc(value || '#000000')}" aria-label="${esc(spec.label)}">
          <input id="${id}" class="cfg-input" type="text" data-cfg-key="${k}" value="${esc(value || '')}" maxlength="7" placeholder="#RRGGBB">
        </div>
        ${spec.presets?.length ? `<div class="cfg-swatches" role="group" aria-label="Teintes proposées">
          ${spec.presets.map((p) => `<button type="button" class="btn btn-sm" data-cfg-swatch="${esc(p.value)}" data-cfg-swatch-key="${k}" aria-pressed="${String(value).toLowerCase() === p.value.toLowerCase()}"><i style="background:${esc(p.value)}"></i>${esc(p.label)}</button>`).join('')}
        </div>` : ''}`;
      case 'range':
        return `<div class="cfg-range-row">
          <input type="range" data-cfg-key="${k}" min="${spec.min}" max="${spec.max}" step="${spec.step || 1}" value="${esc(value)}">
          <input id="${id}" class="cfg-range-num" type="number" data-cfg-key="${k}" min="${spec.min}" max="${spec.max}" step="${spec.step || 1}" value="${esc(value)}">
          <span class="cfg-unit">${esc(spec.unit || '')}</span>
        </div>`;
      case 'select':
        return `<select id="${id}" class="cfg-select" data-cfg-key="${k}">
          ${(spec.options || []).map((o) => `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>`;
      case 'textarea':
        return `<textarea id="${id}" class="cfg-textarea" data-cfg-key="${k}" maxlength="${spec.maxLength || 500}" placeholder="${esc(spec.placeholder || '')}">${esc(value ?? '')}</textarea>`;
      case 'url':
        return `<input id="${id}" class="cfg-input" type="url" data-cfg-key="${k}" maxlength="${spec.maxLength || 300}" value="${esc(value ?? '')}" placeholder="${esc(spec.placeholder || 'https://…')}">`;
      case 'list': {
        const items = Array.isArray(value) ? value : [];
        return `<div class="cfg-tags">
            ${items.map((item, i) => `<span class="cfg-tag">${esc(item)}<button type="button" data-cfg-list-rm="${k}" data-cfg-idx="${i}" aria-label="Retirer ${esc(item)}">×</button></span>`).join('') || '<span class="muted">Aucun élément</span>'}
          </div>
          <div class="cfg-list-add">
            <input id="${id}" class="cfg-input" type="text" data-cfg-list-input="${k}" placeholder="${esc(spec.placeholder || 'Ajouter un élément…')}">
            <button type="button" class="btn btn-sm" data-cfg-list-add="${k}">Ajouter</button>
          </div>`;
      }
      default:
        return `<input id="${id}" class="cfg-input" type="text" data-cfg-key="${k}" maxlength="${spec.maxLength || 200}" value="${esc(value ?? '')}" placeholder="${esc(spec.placeholder || '')}">`;
    }
  }

  function renderDiffBox() {
    const dirty = getDirtyChanges();
    if (!dirty.length) return '';
    return `<div class="cfg-diff-box">
      <div class="cfg-section-head">
        <strong>Modifications en attente (${dirty.length})</strong>
        <button type="button" class="btn btn-sm btn-quiet" data-cfg-toggle-diff>${cfgState.showDiff ? 'Masquer' : 'Afficher avant / après'}</button>
      </div>
      ${cfgState.showDiff ? dirty.map(({ spec, before, after }) => `
        <div class="cfg-diff-row">
          <span><strong>${esc(spec.label)}</strong></span>
          <span class="cfg-diff-val" title="Valeur actuelle">${esc(formatDisplayValue(before, spec))}</span>
          <span class="muted">→</span>
          <span class="cfg-diff-val after" title="Nouvelle valeur">${esc(formatDisplayValue(after, spec))}</span>
        </div>`).join('') : ''}
    </div>`;
  }

  function renderImportPreview() {
    const p = cfgState.pendingImport;
    if (!p) return '';
    return `<div class="cfg-diff-box">
      <div class="cfg-section-head">
        <strong>Validation de l’import JSON (${p.diff.length} changement${p.diff.length > 1 ? 's' : ''})</strong>
        <div class="cfg-footer-group">
          <button type="button" class="btn btn-sm" data-cfg-import-cancel>Annuler</button>
          <button type="button" class="btn btn-sm btn-primary" data-cfg-import-confirm>Confirmer et appliquer</button>
        </div>
      </div>
      ${p.unknownKeys.length ? `<small class="cfg-error-msg">Clés inconnues ignorées : ${esc(p.unknownKeys.join(', '))}</small>` : ''}
      ${p.diff.length ? p.diff.map((d) => `
        <div class="cfg-diff-row">
          <span><strong>${esc(d.label)}</strong></span>
          <span class="cfg-diff-val">${esc(formatDisplayValue(d.before, d))}</span>
          <span class="muted">→</span>
          <span class="cfg-diff-val after">${esc(formatDisplayValue(d.after, d))}</span>
        </div>`).join('') : '<span class="muted">Aucune différence avec la configuration actuelle.</span>'}
    </div>`;
  }

  function renderHistory() {
    const history = cfgState.data?.history || [];
    if (!history.length) {
      return `<div class="cfg-section-head"><div><h3>Historique & Audit</h3><p class="muted">Aucune modification enregistrée pour le moment.</p></div></div>`;
    }
    return `<div class="cfg-section-head">
        <div><h3>Historique & Audit</h3><p class="muted">Journal des dernières modifications de configuration (secrets masqués).</p></div>
      </div>
      ${history.map((h) => `
        <div class="cfg-history-item">
          <div class="cfg-history-head">
            <div>
              <strong>v${esc(h.version)} · ${esc(h.action)}</strong>
              <span class="muted"> — ${esc(new Date(h.timestamp).toLocaleString('fr-FR'))} · par ${esc(h.actor || 'admin')}</span>
            </div>
            <button type="button" class="btn btn-sm" data-cfg-restore="${esc(h.id)}">Restaurer cette version</button>
          </div>
          ${(h.diff || []).map((d) => `
            <div class="cfg-diff-row">
              <span>${esc(d.label || d.key)}</span>
              <span class="cfg-diff-val">${esc(formatDisplayValue(d.before, d))}</span>
              <span class="muted">→</span>
              <span class="cfg-diff-val after">${esc(formatDisplayValue(d.after, d))}</span>
            </div>`).join('')}
        </div>`).join('')}`;
  }

  function renderAuthGate() {
    cfgNav.innerHTML = '';
    cfgBody.innerHTML = `<form id="cfg-auth-form" class="cfg-auth-box">
      <h3>Authentification administrateur</h3>
      <p class="muted">Ce serveur exige le jeton <code>AIM_ADMIN_TOKEN</code> pour consulter et modifier la configuration.</p>
      <label for="cfg-token-input">Jeton d’administration</label>
      <input id="cfg-token-input" class="cfg-input" type="password" required placeholder="AIM_ADMIN_TOKEN">
      <div class="cfg-footer-group">
        <button type="submit" class="btn btn-primary">Déverrouiller</button>
      </div>
    </form>`;
  }

  function renderBody() {
    if (!cfgBody) return;
    if (cfgState.authRequired && !cfgState.data) {
      renderAuthGate();
      return;
    }
    if (!cfgState.data) {
      cfgBody.innerHTML = '<p class="muted">Chargement de la configuration…</p>';
      return;
    }

    const warnings = (cfgState.data.warnings || []).map((w) => `<div class="cfg-error-msg">⚠ ${esc(w)}</div>`).join('');
    const banners = warnings + renderImportPreview() + renderDiffBox();

    if (cfgState.section === 'history') {
      cfgBody.innerHTML = banners + renderHistory();
      return;
    }

    const q = cfgState.search.trim().toLowerCase();
    const sec = cfgState.data.sections.find((s) => s.id === cfgState.section) || cfgState.data.sections[0];
    const items = cfgState.data.schema.filter((s) => {
      if (q) return `${s.label} ${s.help} ${s.group} ${s.key}`.toLowerCase().includes(q);
      return s.section === sec.id;
    });

    const groups = new Map();
    for (const item of items) {
      const g = q ? `${cfgState.data.sections.find((x) => x.id === item.section)?.label || ''} · ${item.group}` : item.group;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(item);
    }

    const groupsHtml = groups.size ? [...groups.entries()].map(([gName, fields]) => `
      <details class="cfg-group" open>
        <summary>${esc(gName)} <span class="muted">(${fields.length})</span></summary>
        <div class="cfg-fields">
          ${fields.map((spec) => {
            const val = cfgState.draft[spec.key];
            const isDirty = JSON.stringify(val) !== JSON.stringify(cfgState.data.values[spec.key]);
            const err = cfgState.errors[spec.key];
            return `<div class="cfg-field ${isDirty ? 'is-dirty' : ''} ${err ? 'has-error' : ''}">
              <div class="cfg-meta">
                <div class="cfg-label-row">
                  <label class="cfg-label" for="cfg-f-${esc(spec.key.replace(/[^a-zA-Z0-9_-]/g, '-'))}">${esc(spec.label)}</label>
                  <span class="cfg-help-icon" title="${esc(spec.help)}" aria-label="${esc(spec.help)}">?</span>
                  ${spec.secret ? '<span class="cfg-chip cfg-chip-secret">Secret</span>' : ''}
                  ${isDirty ? '<span class="cfg-chip cfg-chip-dirty">Modifié</span>' : ''}
                </div>
                <span class="cfg-help">${esc(spec.help)}</span>
                <span class="cfg-default">Défaut : ${esc(formatDisplayValue(spec.default, spec))}</span>
              </div>
              <div class="cfg-control">
                ${renderControl(spec, val)}
                ${err ? `<span class="cfg-error-msg" role="alert">${esc(err)}</span>` : ''}
              </div>
            </div>`;
          }).join('')}
        </div>
      </details>`).join('') : '<p class="muted">Aucun paramètre ne correspond à la recherche.</p>';

    cfgBody.innerHTML = `
      ${banners}
      <div class="cfg-section-head">
        <div>
          <h3>${q ? `Résultats pour « ${esc(cfgState.search)} »` : esc(sec.label)}</h3>
          <p class="muted">${q ? `${items.length} paramètre(s) trouvé(s)` : esc(sec.description)}</p>
        </div>
        ${!q ? `<button type="button" class="btn btn-sm" data-cfg-reset-sec="${esc(sec.id)}">Réinitialiser la section</button>` : ''}
      </div>
      ${groupsHtml}`;
  }

  function renderAll() {
    renderNav();
    renderBody();
    updateStatusBar();
  }

  /* ---------- Actions ---------- */

  async function loadAdminConfig() {
    const { ok, status, data } = await apiFetch('/api/config');
    if (status === 401) {
      cfgState.authRequired = true;
      cfgState.data = null;
      setFeedback('Authentification requise.', 'bad');
      renderAll();
      return;
    }
    if (!ok) {
      setFeedback(data.error || 'Impossible de charger la configuration.', 'bad');
      return;
    }
    cfgState.authRequired = false;
    cfgState.data = data;
    cfgState.draft = Object.fromEntries(Object.entries(data.values).map(([k, v]) => [k, cloneVal(v)]));
    cfgState.errors = {};
    cfgState.publicValues = Object.fromEntries(
      data.schema.filter((s) => s.public && !s.secret).map((s) => [s.key, cloneVal(data.values[s.key])]),
    );
    renderAll();
  }

  function updateDraftValue(key, rawValue, { syncDom = true } = {}) {
    const spec = cfgState.data?.schema?.find((s) => s.key === key);
    if (!spec) return;
    let val = rawValue;
    if (spec.type === 'range' || spec.type === 'number') {
      // Un champ vidé reste vide : le serveur le refuse, au lieu d'enregistrer 0.
      val = String(rawValue).trim() === '' ? '' : Number(rawValue);
    }
    cfgState.draft[key] = val;
    delete cfgState.errors[key];
    if (cfgState.preview) {
      applyPublicConfig(cfgState.draft, { isPreview: true });
    }
    if (syncDom) renderAll();
    else updateStatusBar();
  }

  async function saveConfig() {
    const dirty = getDirtyChanges();
    if (!dirty.length) return;
    const patch = {};
    for (const { spec, after } of dirty) {
      if (spec.secret && after === '') continue; // champ vide = ne pas écraser le secret existant
      patch[spec.key] = after;
    }
    const { ok, data } = await apiFetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: patch }),
    });
    if (!ok) {
      const errs = {};
      for (const e of data.errors || []) errs[e.key] = e.error;
      cfgState.errors = errs;
      setFeedback(data.error || 'Erreur de validation.', 'bad');
      renderAll();
      return;
    }
    cfgState.preview = false;
    cfgState.data = data.config;
    cfgState.draft = Object.fromEntries(Object.entries(data.config.values).map(([k, v]) => [k, cloneVal(v)]));
    cfgState.errors = {};
    // Choisir un thème ici vaut choix : un ancien réglage de ce navigateur ne doit pas le masquer.
    if (patch['appearance.defaultTheme']) window.aimTheme.forgetChoice();
    setFeedback(`Configuration enregistrée et appliquée (v${data.config.version}).`, 'ok');
    await loadPublicConfig();
    renderAll();
  }

  function discardChanges() {
    if (!cfgState.data) return;
    cfgState.draft = Object.fromEntries(Object.entries(cfgState.data.values).map(([k, v]) => [k, cloneVal(v)]));
    cfgState.errors = {};
    if (cfgState.preview) {
      cfgState.preview = false;
      applyPublicConfig(cfgState.publicValues);
    }
    setFeedback('Modifications annulées.');
    renderAll();
  }

  async function resetScope(section = null) {
    const label = section
      ? `la section « ${cfgState.data?.sections?.find((s) => s.id === section)?.label || section} »`
      : 'TOUS les paramètres';
    if (!window.confirm(`Restaurer les valeurs par défaut pour ${label} ?`)) return;
    const { ok, data } = await apiFetch('/api/config/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section }),
    });
    if (!ok) {
      setFeedback(data.error || 'Échec de la réinitialisation.', 'bad');
      return;
    }
    cfgState.preview = false;
    cfgState.data = data.config;
    cfgState.draft = Object.fromEntries(Object.entries(data.config.values).map(([k, v]) => [k, cloneVal(v)]));
    setFeedback(`Valeurs par défaut restaurées (v${data.config.version}).`, 'ok');
    await loadPublicConfig();
    renderAll();
  }

  /* ---------- Événements ---------- */

  /** Ouvre les Paramètres, directement sur une recherche si elle est donnée. */
  function openConfig(search = '') {
    setFeedback('');
    cfgState.pendingImport = null;
    cfgState.search = search;
    if (cfgSearch) cfgSearch.value = search;
    if (!cfgModal?.open) cfgModal?.showModal();
    loadAdminConfig();
  }
  window.openConfig = openConfig;
  /** Réglages proposés par la recherche. Vide si le serveur exige un jeton encore inconnu. */
  window.configSchema = async () => {
    const { ok, data } = await apiFetch('/api/config');
    return ok ? data.schema : null;
  };

  cfgBtn?.addEventListener('click', () => openConfig());

  cfgModal?.querySelector('[data-close]')?.addEventListener('click', () => cfgModal.close());

  cfgModal?.addEventListener('close', () => {
    if (cfgState.preview) {
      cfgState.preview = false;
      applyPublicConfig(cfgState.publicValues);
    }
  });

  cfgSearch?.addEventListener('input', () => {
    cfgState.search = cfgSearch.value;
    renderAll();
  });

  cfgNav?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cfg-sec]');
    if (!btn) return;
    cfgState.section = btn.dataset.cfgSec;
    cfgState.search = '';
    if (cfgSearch) cfgSearch.value = '';
    renderAll();
  });

  cfgBody?.addEventListener('submit', async (e) => {
    if (e.target.id === 'cfg-auth-form') {
      e.preventDefault();
      const val = $('cfg-token-input')?.value?.trim() || '';
      cfgState.adminToken = val;
      sessionStorage.setItem('aim.adminToken', val);
      await loadAdminConfig();
    }
  });

  cfgBody?.addEventListener('change', (e) => {
    const el = e.target;
    const key = el.dataset?.cfgKey;
    if (!key) return;
    if (el.type === 'checkbox') updateDraftValue(key, el.checked);
    else updateDraftValue(key, el.value);
  });

  cfgBody?.addEventListener('input', (e) => {
    const el = e.target;
    const key = el.dataset?.cfgKey;
    if (!key) return;
    if (el.type === 'range' || el.type === 'number') {
      const num = Number(el.value);
      const siblings = cfgBody.querySelectorAll(`[data-cfg-key="${CSS.escape(key)}"]`);
      for (const s of siblings) {
        if (s !== el) s.value = String(num);
      }
      updateDraftValue(key, num, { syncDom: false });
    } else if (el.hasAttribute('data-cfg-color-picker')) {
      const textSibling = el.parentElement?.querySelector('input[type="text"]');
      if (textSibling) textSibling.value = el.value;
      updateDraftValue(key, el.value, { syncDom: false });
    }
  });

  cfgBody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-cfg-toggle-diff')) {
      cfgState.showDiff = !cfgState.showDiff;
      renderBody();
      return;
    }
    if (btn.dataset.cfgResetSec) {
      await resetScope(btn.dataset.cfgResetSec);
      return;
    }
    if (btn.dataset.cfgSwatch) {
      updateDraftValue(btn.dataset.cfgSwatchKey, btn.dataset.cfgSwatch);
      return;
    }
    if (btn.dataset.cfgListAdd) {
      const key = btn.dataset.cfgListAdd;
      const input = cfgBody.querySelector(`[data-cfg-list-input="${CSS.escape(key)}"]`);
      const val = String(input?.value || '').trim();
      if (!val) return;
      const list = Array.isArray(cfgState.draft[key]) ? [...cfgState.draft[key]] : [];
      if (!list.includes(val)) list.push(val);
      updateDraftValue(key, list);
      return;
    }
    if (btn.dataset.cfgListRm !== undefined) {
      const key = btn.dataset.cfgListRm;
      const idx = Number(btn.dataset.cfgIdx);
      const list = Array.isArray(cfgState.draft[key]) ? [...cfgState.draft[key]] : [];
      list.splice(idx, 1);
      updateDraftValue(key, list);
      return;
    }
    if (btn.dataset.cfgRestore) {
      if (!window.confirm('Restaurer cette version de la configuration ?')) return;
      const { ok, data } = await apiFetch('/api/config/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revisionId: btn.dataset.cfgRestore }),
      });
      if (!ok) {
        setFeedback(data.error || 'Restauration impossible.', 'bad');
        return;
      }
      cfgState.data = data.config;
      cfgState.draft = Object.fromEntries(Object.entries(data.config.values).map(([k, v]) => [k, cloneVal(v)]));
      setFeedback(`Version restaurée (v${data.config.version}).`, 'ok');
      await loadPublicConfig();
      renderAll();
      return;
    }
    if (btn.hasAttribute('data-cfg-import-cancel')) {
      cfgState.pendingImport = null;
      renderBody();
      return;
    }
    if (btn.hasAttribute('data-cfg-import-confirm') && cfgState.pendingImport) {
      const { ok, data } = await apiFetch('/api/config/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: cfgState.pendingImport.payload, dryRun: false }),
      });
      if (!ok) {
        setFeedback(data.error || 'Import impossible.', 'bad');
        return;
      }
      cfgState.pendingImport = null;
      cfgState.data = data.config;
      cfgState.draft = Object.fromEntries(Object.entries(data.config.values).map(([k, v]) => [k, cloneVal(v)]));
      setFeedback(`Configuration importée avec succès (v${data.config.version}).`, 'ok');
      await loadPublicConfig();
      renderAll();
    }
  });

  cfgBtnPreview?.addEventListener('click', () => {
    cfgState.preview = !cfgState.preview;
    if (cfgState.preview) {
      applyPublicConfig(cfgState.draft, { isPreview: true });
      setFeedback('Mode aperçu actif — modifications non enregistrées.');
    } else {
      applyPublicConfig(cfgState.publicValues);
      setFeedback('Aperçu désactivé.');
    }
    updateStatusBar();
  });

  cfgBtnDiscard?.addEventListener('click', discardChanges);
  cfgBtnSave?.addEventListener('click', saveConfig);
  cfgBtnResetAll?.addEventListener('click', () => resetScope(null));

  cfgBtnExport?.addEventListener('click', async () => {
    const res = await fetch('/api/config/export', { headers: adminHeaders() });
    if (!res.ok) {
      setFeedback('Export impossible.', 'bad');
      return;
    }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'aim-config.json';
    a.click();
    URL.revokeObjectURL(a.href);
    setFeedback('Configuration exportée (secrets masqués).', 'ok');
  });

  cfgBtnImport?.addEventListener('click', () => cfgImportFile?.click());
  cfgImportFile?.addEventListener('change', async () => {
    const file = cfgImportFile.files?.[0];
    cfgImportFile.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const { ok, data } = await apiFetch('/api/config/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: parsed, dryRun: true }),
      });
      if (!ok) {
        setFeedback(data.error || 'Fichier JSON invalide.', 'bad');
        return;
      }
      cfgState.pendingImport = { payload: parsed, diff: data.diff || [], unknownKeys: data.unknownKeys || [] };
      cfgState.section = cfgState.section === 'history' ? 'appearance' : cfgState.section;
      setFeedback('Fichier validé — vérifiez les changements puis confirmez.', 'ok');
      renderAll();
    } catch {
      setFeedback('Le fichier sélectionné n’est pas un JSON valide.', 'bad');
    }
  });

  // Chargement initial + écoute temps réel réutilisant le flux SSE principal de app.js (0 connexion supplémentaire).
  loadPublicConfig();
  window.addEventListener('aim:config', (e) => {
    const values = e.detail;
    if (!values || typeof values !== 'object') return;
    cfgState.publicValues = values;
    if (!cfgState.preview) applyPublicConfig(values);
  });
})();
