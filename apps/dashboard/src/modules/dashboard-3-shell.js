/**
 * CYBERVPS 3.0 — UNIFIED SHELL, 6-GROUP NAVIGATION, CTRL+K PALETTE & DENSITY ENGINE
 */
(function () {
  const GROUPS = [
    { id: 'workspace', label: 'A · WORKSPACE', routes: ['overview', 'wall', 'machines', 'device-workspace', 'vpn', 'bridge', 'infra'] },
    { id: 'remote', label: 'B · REMOTE ACCESS', routes: ['desktop', 'terminal', 'sessions', 'files', 'connectivity', 'tunnels', 'ports'] },
    { id: 'operations', label: 'C · OPERATIONS', routes: ['apps', 'processes', 'services', 'monitoring', 'hardware', 'details', 'network', 'firewall', 'eventviewer', 'registry', 'updates', 'backups', 'recovery', 'automation', 'jobs'] },
    { id: 'security', label: 'D · SECURITY & AUDIT', routes: ['security', 'maintenance', 'resilience', 'logs'] },
    { id: 'deployment', label: 'E · DEPLOYMENT', routes: ['installer', 'agents', 'backends', 'hosting'] },
    { id: 'admin', label: 'F · ADMINISTRATION & AI', routes: ['copilot', 'doctor', 'integrations', 'replit', 'settings'] }
  ];

  function extractRouteFromLink(a) {
    const oc = a.getAttribute('onclick') || '';
    const m = oc.match(/navigate\(['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  }

  function getSavedJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) { return fallback; }
  }

  function setSavedJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function applyDensity(density) {
    const valid = ['compact', 'balanced', 'spacious'].includes(density) ? density : 'balanced';
    document.body.classList.remove('density-compact', 'density-balanced', 'density-spacious');
    document.body.classList.add('density-' + valid);
    localStorage.setItem('cvps_density', valid);
    const sel = document.getElementById('cvps-density-select');
    if (sel) sel.value = valid;
  }

  function injectStyles() {
    if (document.getElementById('cvps-3-shell-css')) return;
    const style = document.createElement('style');
    style.id = 'cvps-3-shell-css';
    style.textContent = `
      body.density-compact .card { margin-bottom: 0.65rem; }
      body.density-compact .card-body { padding: 0.75rem 0.9rem; }
      body.density-compact th, body.density-compact td { padding: 0.42rem 0.6rem; font-size: 0.78rem; }
      body.density-spacious .card-body { padding: 1.45rem; }
      body.sidebar-collapsed #app-sidebar { width: 64px; min-width: 64px; overflow-y: auto; overflow-x: hidden; }
      body.sidebar-collapsed #app-sidebar .brand-info,
      body.sidebar-collapsed #app-sidebar .nav-group-title,
      body.sidebar-collapsed #app-sidebar #cvps-nav-filter-wrap,
      body.sidebar-collapsed #app-sidebar #cvps-fav-group,
      body.sidebar-collapsed #app-sidebar #cvps-grouped-nav,
      body.sidebar-collapsed #app-sidebar .sidebar-footer { display: none; }
      .cvps-nav-group-hdr { display:flex; align-items:center; justify-content:space-between; padding:0.5rem 0.95rem 0.25rem; font-size:0.68rem; font-weight:700; letter-spacing:0.08em; color:var(--text-muted); cursor:pointer; user-select:none; border-top:1px solid rgba(148,163,184,0.08); margin-top:0.35rem; }
      .cvps-nav-group-hdr:hover { color:var(--accent-cyan); }
      .cvps-nav-pin { opacity:0.25; margin-left:auto; font-size:0.75rem; padding:0 4px; cursor:pointer; }
      .nav-item:hover .cvps-nav-pin, .cvps-nav-pin.pinned { opacity:1; color:#fbbf24; }
      #cvps-cmd-palette { position:fixed; inset:0; background:rgba(2,6,23,0.75); backdrop-filter:blur(4px); z-index:9999; display:none; align-items:flex-start; justify-content:center; padding-top:9vh; }
      #cvps-cmd-palette.open { display:flex; }
      .cvps-cmd-box { width:min(680px, 92vw); background:var(--bg-surface); border:1px solid var(--border-strong); border-radius:12px; box-shadow:0 24px 64px rgba(0,0,0,0.65); overflow:hidden; }
      .cvps-cmd-row { padding:0.62rem 1rem; border-bottom:1px solid var(--border-subtle); display:flex; justify-content:space-between; align-items:center; cursor:pointer; font-size:0.84rem; }
      .cvps-cmd-row:hover { background:var(--bg-surface-hover); }
      .nav-item { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    `;
    document.head.appendChild(style);
  }

  function enhanceSidebar() {
    const sidebar = document.getElementById('app-sidebar');
    if (!sidebar || sidebar.dataset.v3init) return;
    sidebar.dataset.v3init = '1';

    const origList = sidebar.querySelector('ul.nav-list');
    if (!origList) return;

    const allLinks = Array.from(origList.querySelectorAll('a.nav-item'));
    const byRoute = new Map();
    for (const a of allLinks) {
      const r = extractRouteFromLink(a);
      if (r && !byRoute.has(r)) byRoute.set(r, a);
    }

    const oldSection = sidebar.querySelector('.nav-section');
    if (oldSection) oldSection.style.display = 'none';

    const scrollWrap = document.createElement('div');
    scrollWrap.id = 'cvps-nav-scroll';

    const filterWrap = document.createElement('div');
    filterWrap.id = 'cvps-nav-filter-wrap';
    filterWrap.style.cssText = 'padding:0.45rem 0.85rem 0.35rem; display:flex; gap:0.35rem; align-items:center;';
    filterWrap.innerHTML = `
      <input id="cvps-nav-filter" class="form-control" placeholder="Filter nav (Ctrl+K)..." style="font-size:0.75rem; padding:0.3rem 0.55rem; flex:1;" />
      <button type="button" class="btn btn-secondary" style="padding:0.28rem 0.5rem; font-size:0.72rem;" title="Collapse Sidebar" onclick="window.CyberShell.toggleRail()">⇔</button>
    `;

    const favContainer = document.createElement('div');
    favContainer.id = 'cvps-fav-group';

    const collapsedState = getSavedJson('cvps_nav_groups', {});
    const container = document.createElement('div');
    container.id = 'cvps-grouped-nav';

    GROUPS.forEach((grp) => {
      const grpEl = document.createElement('div');
      const hdr = document.createElement('div');
      hdr.className = 'cvps-nav-group-hdr';
      const isCol = Boolean(collapsedState[grp.id]);
      hdr.innerHTML = `<span class="nav-group-title">${grp.label}</span><span>${isCol ? '+' : '−'}</span>`;
      const ul = document.createElement('ul');
      ul.className = 'nav-list';
      ul.style.display = isCol ? 'none' : 'block';

      grp.routes.forEach((rId) => {
        const a = byRoute.get(rId);
        if (!a) return;
        const li = document.createElement('li');
        a.setAttribute('data-route', rId);
        const pin = document.createElement('span');
        pin.className = 'cvps-nav-pin';
        pin.textContent = '★';
        pin.title = 'Pin to Favorites';
        pin.onclick = (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          toggleFavorite(rId);
        };
        a.appendChild(pin);
        li.appendChild(a);
        ul.appendChild(li);
      });

      hdr.onclick = () => {
        const cur = ul.style.display === 'none';
        ul.style.display = cur ? 'block' : 'none';
        hdr.querySelector('span:last-child').textContent = cur ? '−' : '+';
        collapsedState[grp.id] = !cur;
        setSavedJson('cvps_nav_groups', collapsedState);
      };

      if (ul.children.length > 0) {
        grpEl.appendChild(hdr);
        grpEl.appendChild(ul);
        container.appendChild(grpEl);
      }
    });

    // Preserve any uncategorized items safely
    const remainingLis = Array.from(origList.querySelectorAll('li')).filter(li => li.children.length > 0);
    if (remainingLis.length > 0) {
      remainingLis.forEach(li => container.appendChild(li));
    }
    scrollWrap.appendChild(filterWrap);
    scrollWrap.appendChild(favContainer);
    scrollWrap.appendChild(container);
    origList.replaceWith(scrollWrap);

    renderFavorites();

    const filterInput = document.getElementById('cvps-nav-filter');
    if (filterInput) {
      filterInput.addEventListener('input', () => {
        const q = filterInput.value.trim().toLowerCase();
        container.querySelectorAll('a.nav-item').forEach((a) => {
          const text = a.textContent.toLowerCase();
          a.parentElement.style.display = (!q || text.includes(q)) ? '' : 'none';
        });
        if (q) {
          container.querySelectorAll('ul.nav-list').forEach(u => { u.style.display = 'block'; });
        }
      });
    }
  }

  function renderFavorites() {
    const favBox = document.getElementById('cvps-fav-group');
    if (!favBox) return;
    const favs = getSavedJson('cvps_nav_favs', ['overview', 'machines', 'desktop', 'installer']);
    document.querySelectorAll('.cvps-nav-pin').forEach(p => {
      const r = p.parentElement && p.parentElement.getAttribute('data-route');
      if (favs.includes(r)) p.classList.add('pinned');
      else p.classList.remove('pinned');
    });
    if (!favs.length) { favBox.innerHTML = ''; return; }
    favBox.innerHTML = `<div style="padding:0.25rem 0.85rem; font-size:0.65rem; font-weight:700; color:#fbbf24;">★ PINNED</div><div style="display:flex; gap:0.24rem; flex-wrap:wrap; padding:0.12rem 0.75rem 0.35rem;">${favs.slice(0, 6).map(r => `<button type="button" class="btn btn-secondary" style="font-size:0.65rem; padding:0.14rem 0.4rem;" onclick="navigate('${r}')">${r}</button>`).join('')}</div>`;
  }

  function toggleFavorite(routeId) {
    let favs = getSavedJson('cvps_nav_favs', ['overview', 'machines', 'desktop', 'installer']);
    if (favs.includes(routeId)) favs = favs.filter(x => x !== routeId);
    else favs.push(routeId);
    setSavedJson('cvps_nav_favs', favs);
    renderFavorites();
  }

  function enhanceHeader() {
    const hdrRight = document.querySelector('.header-right');
    if (!hdrRight || document.getElementById('cvps-cmd-trigger')) return;

    const btnCmd = document.createElement('button');
    btnCmd.id = 'cvps-cmd-trigger';
    btnCmd.className = 'btn btn-secondary';
    btnCmd.title = 'Global Command Palette (Ctrl+K)';
    btnCmd.style.cssText = 'font-size:0.74rem; padding:0.3rem 0.55rem; border-color:rgba(56,189,248,0.35);';
    btnCmd.innerHTML = '🔍 Search <kbd style="font-size:0.62rem; opacity:0.8; margin-left:3px;">Ctrl+K</kbd>';
    btnCmd.onclick = () => openCommandPalette();

    const selDen = document.createElement('select');
    selDen.id = 'cvps-density-select';
    selDen.className = 'form-control';
    selDen.title = 'Dashboard Density';
    selDen.style.cssText = 'width:auto; font-size:0.72rem; padding:0.24rem 0.4rem;';
    selDen.innerHTML = '<option value="balanced">Balanced</option><option value="compact">Compact</option><option value="spacious">Spacious</option>';
    selDen.onchange = () => applyDensity(selDen.value);

    const freshPill = document.createElement('span');
    freshPill.id = 'cvps-freshness-pill';
    freshPill.className = 'badge badge-subtle';
    freshPill.style.cssText = 'font-size:0.68rem; white-space:nowrap;';
    freshPill.textContent = 'Syncing...';

    hdrRight.insertBefore(freshPill, hdrRight.firstChild);
    hdrRight.insertBefore(selDen, hdrRight.firstChild);
    hdrRight.insertBefore(btnCmd, hdrRight.firstChild);

    applyDensity(localStorage.getItem('cvps_density') || 'balanced');
    setInterval(() => {
      const machines = (window.appState && window.appState.machines) || [];
      const online = machines.filter(m => m.status === 'online').length;
      const el = document.getElementById('cvps-freshness-pill');
      if (el) el.textContent = `${online}/${machines.length} Online · ${new Date().toLocaleTimeString()}`;
    }, 3000);
  }

  function ensureCommandPalette() {
    if (document.getElementById('cvps-cmd-palette')) return;
    const modal = document.createElement('div');
    modal.id = 'cvps-cmd-palette';
    modal.innerHTML = `
      <div class="cvps-cmd-box">
        <div style="padding:0.8rem 1rem; border-bottom:1px solid var(--border-subtle); display:flex; gap:0.5rem; align-items:center;">
          <span style="color:var(--accent-cyan);">⌘</span>
          <input id="cvps-cmd-input" class="form-control" placeholder="Search devices, IPs, SSH profiles, jobs, or modules..." style="flex:1; font-size:0.9rem; border:none; background:transparent; box-shadow:none;" />
          <button type="button" class="btn btn-secondary" style="font-size:0.72rem; padding:0.2rem 0.5rem;" onclick="window.CyberShell.closePalette()">ESC</button>
        </div>
        <div id="cvps-cmd-results" style="max-height:380px; overflow:auto;"></div>
      </div>
    `;
    modal.onclick = (e) => { if (e.target === modal) closeCommandPalette(); };
    document.body.appendChild(modal);

    const input = document.getElementById('cvps-cmd-input');
    input.addEventListener('input', () => renderPaletteResults(input.value));
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
      } else if (e.key === 'Escape') {
        closeCommandPalette();
      }
    });
  }

  function openCommandPalette() {
    ensureCommandPalette();
    const modal = document.getElementById('cvps-cmd-palette');
    modal.classList.add('open');
    const input = document.getElementById('cvps-cmd-input');
    input.value = '';
    renderPaletteResults('');
    setTimeout(() => input.focus(), 20);
  }

  function closeCommandPalette() {
    const modal = document.getElementById('cvps-cmd-palette');
    if (modal) modal.classList.remove('open');
  }

  function renderPaletteResults(query) {
    const box = document.getElementById('cvps-cmd-results');
    if (!box) return;
    const q = String(query || '').trim().toLowerCase();
    const items = [];

    const machines = (window.appState && window.appState.machines) || [];
    machines.forEach((m) => {
      const n = window.CyberCapabilities ? window.CyberCapabilities.normalizeDevice(m) : { id: m.id, hostname: m.hostname || m.id, distribution: m.os, status: m.status };
      items.push({
        label: `Open Device: ${n.hostname} (${n.id})`,
        meta: `${n.distribution} · ${n.status} · ${n.virtual_ip || 'no-vip'}`,
        action: () => {
          if (window.CyberDeviceWorkspace) window.CyberDeviceWorkspace.open(m.id);
          else navigate('machines');
        }
      });
    });

    GROUPS.forEach((g) => {
      g.routes.forEach((r) => {
        items.push({
          label: `Module: ${r}`,
          meta: g.label,
          action: () => navigate(r)
        });
      });
    });

    items.push({ label: 'Action: Open Installer Center (Mint Code / Generate)', meta: 'DEPLOYMENT', action: () => navigate('installer') });
    items.push({ label: 'Action: Open Background Jobs Center', meta: 'OPERATIONS', action: () => navigate('jobs') });
    items.push({ label: 'Action: Filter Offline Devices', meta: 'FLEET', action: () => { navigate('machines'); if (window.Cyber3Ops) window.Cyber3Ops.filterStatus('offline'); } });

    const filtered = items.filter(it => !q || it.label.toLowerCase().includes(q) || it.meta.toLowerCase().includes(q)).slice(0, 20);
    window.__cvpsCmdActions = filtered;
    box.innerHTML = filtered.length ? filtered.map((it, idx) => `
      <div class="cvps-cmd-row" onclick="window.__cvpsCmdActions[${idx}].action(); window.CyberShell.closePalette();">
        <span>${it.label}</span>
        <span class="badge badge-subtle" style="font-size:0.68rem;">${it.meta}</span>
      </div>
    `).join('') : '<div style="padding:1rem; color:var(--text-muted); text-align:center;">No matching devices or modules.</div>';
  }

  function init() {
    injectStyles();
    enhanceSidebar();
    enhanceHeader();
    ensureCommandPalette();
  }

  window.CyberShell = {
    init,
    openCommandPalette,
    closePalette: closeCommandPalette,
    applyDensity,
    toggleRail: () => document.body.classList.toggle('sidebar-collapsed'),
    GROUPS
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else setTimeout(init, 30);
})();
