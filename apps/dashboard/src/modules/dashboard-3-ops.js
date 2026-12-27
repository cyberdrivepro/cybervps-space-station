/**
 * CYBERVPS 3.0 — INSTALLER CENTER, JOBS CENTER, OVERVIEW WIDGETS & FLEET FILTERS
 */
(function () {
  function req(path, opts = {}) {
    if (window.api && typeof window.api.request === 'function') return window.api.request(path, opts);
    const headers = typeof window.getAuthHeaders === 'function' ? window.getAuthHeaders() : {};
    return fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...headers, ...(opts.headers || {}) } })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; });
  }
  function esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  let fleetFilters = { q: '', os: 'all', status: 'all' };

  async function mountInstallerCenter() {
    const root = document.getElementById('installer-view-root');
    if (!root) return;
    if (!root.dataset.init) {
      root.dataset.init = '1';
      root.innerHTML = `
        <div class="card" style="border:1px solid rgba(56,189,248,0.35);">
          <div class="card-header" style="flex-wrap:wrap; gap:0.75rem;">
            <div>
              <div class="card-title">📦 CyberVPS 3.0 Installer &amp; Release Center <span class="badge badge-cyan" style="font-size:0.7rem;">EXE · MSI · PS1 · Linux</span></div>
              <div class="card-desc">Zero permanent secrets embedded. Issue 1-time CVPS-XXXX-XXXX codes or short-lived dashboard activation packages.</div>
            </div>
            <button class="btn btn-secondary" onclick="window.Cyber3Ops.mountInstallerCenter()">↻ Refresh Releases</button>
          </div>
          <div class="card-body">
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem; padding:0.75rem; border:1px solid var(--border-subtle); border-radius:8px;">
              <input id="c3-inst-org" class="form-control" value="default" placeholder="Org ID" style="max-width:120px; font-size:0.78rem;" />
              <input id="c3-inst-grp" class="form-control" value="production" placeholder="Device Group" style="max-width:140px; font-size:0.78rem;" />
              <select id="c3-inst-scope" class="form-control" style="max-width:170px; font-size:0.78rem;">
                <option value="auto">Scope: Auto (Standard First)</option>
                <option value="user">Scope: Per-User (No UAC)</option>
                <option value="machine">Scope: Machine (Admin)</option>
              </select>
              <select id="c3-inst-arch" class="form-control" style="max-width:95px; font-size:0.78rem;">
                <option value="x64">x64</option>
                <option value="arm64">ARM64</option>
              </select>
              <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.Cyber3Ops.mintCode()">🎟️ Mint 1-Time Code</button>
              <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.Cyber3Ops.generatePkg()">⚡ Generate Preconfigured Package</button>
            </div>
            <div id="c3-inst-artifacts" style="display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:0.65rem; margin-bottom:1rem;"></div>
            <pre id="c3-inst-pre" style="font-size:0.76rem; background:rgba(2,6,23,0.55); padding:0.9rem; border-radius:8px; max-height:300px; overflow:auto;">Loading installer manifest...</pre>
          </div>
        </div>
      `;
    }
    const artEl = document.getElementById('c3-inst-artifacts');
    const preEl = document.getElementById('c3-inst-pre');
    try {
      const [rel, st, codes] = await Promise.all([
        req('/api/v1/installer/releases').catch(e => ({ error: e.message })),
        req('/api/v1/installer/status').catch(e => ({ error: e.message })),
        req('/api/v1/installer/codes').catch(() => ({ codes: [] }))
      ]);
      const arts = (rel.release && rel.release.artifacts) || [];
      if (artEl) {
        artEl.innerHTML = arts.length ? arts.map(a => `
          <div class="card" style="padding:0.7rem; border:1px solid var(--border-subtle);">
            <div style="font-weight:700; font-size:0.84rem;">${esc(a.filename)}</div>
            <div style="font-size:0.72rem; color:var(--text-muted); margin:0.2rem 0;">${esc(a.target_mode)} · ${Math.round((a.size_bytes || 0) / 1024)} KB · Sig: <strong style="color:${a.authenticode_status === 'Valid' ? '#4ade80' : '#fbbf24'};">${esc(a.authenticode_status)}</strong></div>
            <div style="font-family:var(--font-mono); font-size:0.66rem; word-break:break-all; color:var(--accent-cyan);">SHA256: ${esc((a.sha256 || '').slice(0, 24))}...</div>
          </div>
        `).join('') : '<div style="color:var(--text-muted); font-size:0.8rem;">No local dist/windows artifacts built yet. Run build-windows-installers.ps1 on Windows.</div>';
      }
      if (preEl) preEl.textContent = JSON.stringify({ deployed_devices: st.devices || [], recent_install_runs: st.installations || [], activation_codes: codes.codes || [] }, null, 2);
    } catch (err) {
      if (preEl) preEl.textContent = err.message;
    }
  }

  async function mountJobsCenter() {
    const root = document.getElementById('jobs-view-root');
    if (!root) return;
    if (!root.dataset.init) {
      root.dataset.init = '1';
      root.innerHTML = `
        <div class="card" style="border:1px solid rgba(139,92,246,0.35);">
          <div class="card-header">
            <div>
              <div class="card-title">⚙️ Unified Jobs &amp; Background Operations Center</div>
              <div class="card-desc">Persistent idempotent jobs &amp; background installations — safe to reattach across disconnects without duplicate runs.</div>
            </div>
            <button class="btn btn-secondary" onclick="window.Cyber3Ops.mountJobsCenter()">↻ Refresh Jobs</button>
          </div>
          <div class="card-body">
            <pre id="c3-jobs-pre" style="font-size:0.77rem; background:rgba(2,6,23,0.55); padding:1rem; border-radius:8px; max-height:440px; overflow:auto;">Loading background jobs...</pre>
          </div>
        </div>
      `;
    }
    const pre = document.getElementById('c3-jobs-pre');
    try {
      const [jobs, inst] = await Promise.all([
        req('/api/v1/jobs').catch(e => ({ error: e.message })),
        req('/api/v1/installer/status').catch(e => ({ error: e.message }))
      ]);
      if (pre) pre.textContent = JSON.stringify({ persistent_jobs: jobs.jobs || [], installer_transactions: inst.installations || [] }, null, 2);
    } catch (err) {
      if (pre) pre.textContent = err.message;
    }
  }

  function injectFleetFilterBar() {
    const machCard = document.querySelector('#view-machines .card');
    if (!machCard || document.getElementById('c3-fleet-filter-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'c3-fleet-filter-bar';
    bar.style.cssText = 'display:flex; gap:0.5rem; flex-wrap:wrap; padding:0.75rem 1.25rem; border-bottom:1px solid var(--border-subtle); background:rgba(15,23,42,0.35); align-items:center;';
    bar.innerHTML = `
      <input id="c3-flt-q" class="form-control" placeholder="Search hostname, ID, IP..." style="max-width:220px; font-size:0.78rem;" oninput="window.Cyber3Ops.applyFleetFilter()" />
      <select id="c3-flt-os" class="form-control" style="max-width:140px; font-size:0.78rem;" onchange="window.Cyber3Ops.applyFleetFilter()">
        <option value="all">OS: All</option>
        <option value="windows">Windows</option>
        <option value="linux">Linux</option>
      </select>
      <select id="c3-flt-st" class="form-control" style="max-width:140px; font-size:0.78rem;" onchange="window.Cyber3Ops.applyFleetFilter()">
        <option value="all">Status: All</option>
        <option value="online">Online</option>
        <option value="offline">Offline</option>
      </select>
      <button type="button" class="btn btn-secondary" style="font-size:0.74rem;" onclick="window.Cyber3Ops.exportCsv()">⬇ Export CSV</button>
    `;
    const tableWrap = machCard.querySelector('.table-container');
    if (tableWrap) machCard.insertBefore(bar, tableWrap);
  }

  function applyFleetFilter() {
    fleetFilters.q = (document.getElementById('c3-flt-q')?.value || '').trim().toLowerCase();
    fleetFilters.os = document.getElementById('c3-flt-os')?.value || 'all';
    fleetFilters.status = document.getElementById('c3-flt-st')?.value || 'all';

    const tbody = document.getElementById('machines-table-body');
    if (!tbody) return;
    Array.from(tbody.querySelectorAll('tr')).forEach((tr) => {
      const txt = tr.textContent.toLowerCase();
      const matchQ = !fleetFilters.q || txt.includes(fleetFilters.q);
      const matchOs = fleetFilters.os === 'all' || txt.includes(fleetFilters.os);
      const matchSt = fleetFilters.status === 'all' || (fleetFilters.status === 'online' ? txt.includes('online') : !txt.includes('online'));
      tr.style.display = (matchQ && matchOs && matchSt) ? '' : 'none';
    });
  }

  function injectOverviewStrip() {
    const ov = document.getElementById('view-overview');
    if (!ov || document.getElementById('c3-overview-strip')) return;
    const strip = document.createElement('div');
    strip.id = 'c3-overview-strip';
    strip.className = 'card';
    strip.style.cssText = 'margin-bottom:1rem; border:1px solid rgba(56,189,248,0.28);';
    strip.innerHTML = `
      <div class="card-header" style="padding:0.75rem 1.15rem; flex-wrap:wrap; gap:0.5rem;">
        <div>
          <div class="card-title" style="font-size:0.98rem;">🧭 CyberVPS 3.0 Fleet Breakdown <span class="badge badge-cyan" style="font-size:0.68rem;">Windows + Linux Command Center</span></div>
        </div>
        <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" style="font-size:0.74rem; padding:0.28rem 0.65rem;" onclick="window.CyberDeviceWorkspace && window.CyberDeviceWorkspace.open()">Open Device Workspace</button>
          <button type="button" class="btn btn-secondary" style="font-size:0.74rem; padding:0.28rem 0.65rem;" onclick="navigate('installer')">Installer Center</button>
          <button type="button" class="btn btn-secondary" style="font-size:0.74rem; padding:0.28rem 0.65rem;" onclick="navigate('jobs')">Jobs Center</button>
        </div>
      </div>
      <div class="card-body" id="c3-ov-metrics" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:0.65rem; padding:0.85rem 1.15rem;"></div>
    `;
    ov.insertBefore(strip, ov.firstChild);
    setInterval(refreshOverviewStrip, 3500);
    setTimeout(refreshOverviewStrip, 400);
  }

  function refreshOverviewStrip() {
    const box = document.getElementById('c3-ov-metrics');
    if (!box) return;
    const raw = (window.appState && window.appState.machines) || [];
    const norm = window.CyberCapabilities ? raw.map(window.CyberCapabilities.normalizeDevice).filter(Boolean) : [];
    const winCount = norm.filter(d => d.platform === 'windows').length;
    const linCount = norm.filter(d => d.platform === 'linux').length;
    const online = norm.filter(d => d.status === 'online').length;
    const stale = norm.filter(d => d.status === 'online' && d.stale).length;
    box.innerHTML = `
      <div style="padding:0.55rem; background:var(--bg-base); border:1px solid var(--border-subtle); border-radius:8px;"><div style="font-size:0.7rem; color:var(--text-muted);">ONLINE / TOTAL</div><div style="font-size:1.15rem; font-weight:700; color:#4ade80;">${online} / ${norm.length}</div></div>
      <div style="padding:0.55rem; background:var(--bg-base); border:1px solid var(--border-subtle); border-radius:8px;"><div style="font-size:0.7rem; color:var(--text-muted);">WINDOWS HOSTS</div><div style="font-size:1.15rem; font-weight:700; color:#38bdf8;">${winCount}</div></div>
      <div style="padding:0.55rem; background:var(--bg-base); border:1px solid var(--border-subtle); border-radius:8px;"><div style="font-size:0.7rem; color:var(--text-muted);">LINUX HOSTS</div><div style="font-size:1.15rem; font-weight:700; color:#a78bfa;">${linCount}</div></div>
      <div style="padding:0.55rem; background:var(--bg-base); border:1px solid var(--border-subtle); border-radius:8px;"><div style="font-size:0.7rem; color:var(--text-muted);">STALE HEARTBEATS</div><div style="font-size:1.15rem; font-weight:700; color:${stale ? '#fbbf24' : '#94a3b8'};">${stale}</div></div>
    `;
  }

  window.Cyber3Ops = {
    mountInstallerCenter,
    mountJobsCenter,
    applyFleetFilter,
    filterStatus(st) {
      const sel = document.getElementById('c3-flt-st');
      if (sel) { sel.value = st; applyFleetFilter(); }
    },
    async mintCode() {
      const org_id = document.getElementById('c3-inst-org')?.value.trim() || 'default';
      const device_group = document.getElementById('c3-inst-grp')?.value.trim() || 'default';
      const scope_policy = document.getElementById('c3-inst-scope')?.value || 'auto';
      const res = await req('/api/v1/installer/codes', { method: 'POST', body: JSON.stringify({ org_id, device_group, scope_policy }) });
      document.getElementById('c3-inst-pre').textContent = JSON.stringify(res, null, 2);
    },
    async generatePkg() {
      const org_id = document.getElementById('c3-inst-org')?.value.trim() || 'default';
      const device_group = document.getElementById('c3-inst-grp')?.value.trim() || 'default';
      const preferred_scope = document.getElementById('c3-inst-scope')?.value || 'auto';
      const arch = document.getElementById('c3-inst-arch')?.value || 'x64';
      const res = await req('/api/v1/installer/generate', { method: 'POST', body: JSON.stringify({ org_id, device_group, preferred_scope, arch }) });
      document.getElementById('c3-inst-pre').textContent = JSON.stringify(res.installer, null, 2);
    },
    exportCsv() {
      const machines = (window.appState && window.appState.machines) || [];
      const rows = [['id', 'hostname', 'os', 'arch', 'status', 'virtual_ip', 'last_seen'].join(',')];
      machines.forEach(m => rows.push([m.id, m.hostname, m.os, m.arch, m.status, m.virtual_ip || '', m.last_seen || ''].map(x => `"${String(x || '').replace(/"/g, '""')}"`).join(',')));
      const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `cybervps-fleet-${Date.now()}.csv`;
      a.click();
    },
    init() {
      injectOverviewStrip();
      injectFleetFilterBar();
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => window.Cyber3Ops.init());
  else setTimeout(() => window.Cyber3Ops.init(), 45);
})();
