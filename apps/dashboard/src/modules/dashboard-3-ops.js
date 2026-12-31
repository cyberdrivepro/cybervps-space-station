/**
 * CYBERVPS 3.0 — INSTALLER CENTER, JOBS CENTER, OVERVIEW WIDGETS & FLEET FILTERS
 */
(function () {
  function req(path, opts = {}) {
    if (window.api && typeof window.api.request === 'function') return window.api.request(path, opts);
    if (typeof window.apiRequest === 'function') {
      return window.apiRequest(path, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
      }).then(res => {
        if (!res || res.ok === false) throw new Error((res && res.error) || 'Request failed');
        return res.data !== undefined ? res.data : res;
      });
    }
    const base = typeof window.getActiveBaseUrl === 'function' ? window.getActiveBaseUrl() : '';
    const fullUrl = path.startsWith('http') ? path : `${base}${path.startsWith('/') ? path : '/' + path}`;
    const headers = typeof window.getAuthHeaders === 'function' ? window.getAuthHeaders() : {};
    return fetch(fullUrl, { ...opts, headers: { 'Content-Type': 'application/json', ...headers, ...(opts.headers || {}) } })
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
    refreshOverview3();
    setInterval(refreshOverview3, 3000);
    setTimeout(refreshOverview3, 250);
  }

  async function refreshOverview3() {
    const gr = document.getElementById('v3-greeting');
    if (gr) {
      const hr = new Date().getHours();
      gr.textContent = hr < 12 ? 'Good morning.' : (hr < 18 ? 'Good afternoon.' : 'Good evening.');
    }

    const raw = (window.appState && window.appState.machines) || [];
    const norm = window.CyberCapabilities ? raw.map(window.CyberCapabilities.normalizeDevice).filter(Boolean) : [];
    const winCount = norm.filter(d => d.platform === 'windows').length;
    const linCount = norm.filter(d => d.platform === 'linux').length;
    const online = norm.filter(d => d.status === 'online').length;
    const offline = Math.max(0, norm.length - online);
    const stale = norm.filter(d => d.status === 'online' && d.stale).length;
    const healthPct = norm.length > 0 ? Math.round((online / norm.length) * 100) : null;

    const elOn = document.getElementById('v3-kpi-online');
    const elOff = document.getElementById('v3-kpi-offline');
    const elOs = document.getElementById('v3-kpi-os-split');
    const elSt = document.getElementById('v3-kpi-stale');
    const elHp = document.getElementById('v3-kpi-health');
    const elHl = document.getElementById('v3-kpi-health-label');
    if (elOn) elOn.textContent = String(online);
    if (elOff) elOff.textContent = String(offline);
    if (elOs) elOs.textContent = `Windows: ${winCount} · Linux: ${linCount}`;
    if (elSt) elSt.textContent = `${stale} stale heartbeats`;
    if (elHp) elHp.textContent = healthPct !== null ? `${healthPct}%` : '—';
    if (elHl) elHl.textContent = healthPct === null ? 'No enrolled devices' : (healthPct >= 80 ? 'Healthy' : 'Degraded');

    const fleetBox = document.getElementById('v3-ov-fleet-body');
    if (fleetBox) {
      if (!norm.length) {
        fleetBox.innerHTML = `<div style="padding:1.25rem; text-align:center; color:var(--text-muted); font-size:0.84rem;">No enrolled hosts yet. <button class="btn btn-primary" style="margin-left:0.5rem; padding:0.28rem 0.65rem; font-size:0.76rem;" onclick="navigate('installer')">Open Installer Center</button></div>`;
      } else {
        fleetBox.innerHTML = norm.slice(0, 6).map(d => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:0.55rem 0.7rem; border:1px solid var(--border-subtle); border-radius:8px; margin-bottom:0.45rem; background:var(--bg-base); gap:0.5rem; flex-wrap:wrap;">
            <div style="cursor:pointer;" onclick="window.CyberDeviceWorkspace && window.CyberDeviceWorkspace.open('${esc(d.id)}')">
              <div style="font-weight:600; font-size:0.84rem;">${esc(d.hostname)} <span class="badge ${d.status === 'online' ? 'badge-success' : 'badge-subtle'}" style="font-size:0.65rem;">${esc(d.status)}</span></div>
              <div style="font-size:0.72rem; color:var(--text-muted);">${esc(d.distribution)} · ${esc(d.arch)} · ${esc(d.install_scope)} · ${esc(d.freshness)}</div>
            </div>
            <div style="display:flex; gap:0.3rem; align-items:center;">
              <span style="font-family:var(--font-mono); font-size:0.72rem; color:var(--accent-cyan);">CPU ${d.cpu_pct !== null ? esc(d.cpu_pct) + '%' : '—'}</span>
              <button type="button" class="btn btn-primary" style="padding:0.22rem 0.55rem; font-size:0.71rem;" onclick="window.CyberDeviceWorkspace && window.CyberDeviceWorkspace.open('${esc(d.id)}')">Workspace</button>
              <button type="button" class="btn btn-secondary" style="padding:0.22rem 0.5rem; font-size:0.71rem;" onclick="window.openTerminalForMachine && openTerminalForMachine('${esc(d.id)}')">SSH/Term</button>
            </div>
          </div>
        `).join('');
      }
    }

    // Update Jobs & Sessions summary from live API if authorized (throttled every 12s)
    const nowJobs = Date.now();
    if (window.appState && window.appState.isOnline && !window.appState.authRequired && (!window.__cvpsLastJobsFetch || (nowJobs - window.__cvpsLastJobsFetch > 12000))) {
      window.__cvpsLastJobsFetch = nowJobs;
      try {
        const jobsRes = await req('/api/v1/jobs').catch(() => null);
        if (jobsRes && Array.isArray(jobsRes.jobs)) {
          const running = jobsRes.jobs.filter(j => j.status === 'running' || j.status === 'queued').length;
          const sessEl = document.getElementById('v3-kpi-sessions');
          const subEl = document.getElementById('v3-kpi-jobs-sub');
          const miniEl = document.getElementById('v3-ov-jobs-mini');
          if (sessEl) sessEl.textContent = String(running + online);
          if (subEl) subEl.textContent = `${running} active · ${jobsRes.jobs.length} total jobs`;
          if (miniEl) miniEl.innerHTML = `<div style="padding:0.5rem 0.65rem; border:1px solid var(--border-subtle); border-radius:6px; display:flex; justify-content:space-between; align-items:center;"><span>Background Jobs: <strong>${running} running</strong> / ${jobsRes.jobs.length} logged</span><button type="button" class="btn btn-secondary" style="padding:0.2rem 0.5rem; font-size:0.7rem;" onclick="navigate('jobs')">Jobs Center</button></div>`;
        }
      } catch (_) {}
    }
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
