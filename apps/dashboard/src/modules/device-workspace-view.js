/**
 * CYBERVPS 3.0 — UNIFIED CAPABILITY-DRIVEN DEVICE WORKSPACE
 */
(function () {
  let currentTab = 'summary';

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

  const TABS = [
    { id: 'summary', label: 'Summary', cap: null },
    { id: 'desktop', label: 'Live Desktop', cap: 'remote_desktop' },
    { id: 'terminal', label: 'Terminal & SSH', cap: 'terminal' },
    { id: 'files', label: 'Files', cap: 'file_manager' },
    { id: 'procs', label: 'Processes & Services', cap: 'process_manager' },
    { id: 'hardware', label: 'Hardware & Network', cap: 'hardware_monitoring' },
    { id: 'security', label: 'Security & Logs', cap: 'event_logs' },
    { id: 'registry', label: 'Registry (Win)', cap: 'registry' },
    { id: 'backups', label: 'Backups & Automation', cap: 'backup' }
  ];

  function open(machineId, tab = 'summary') {
    if (window.appState && machineId) window.appState.selectedMachineId = machineId;
    currentTab = tab || 'summary';
    if (typeof window.navigate === 'function') window.navigate('device-workspace');
  }

  async function mount() {
    const root = document.getElementById('device-workspace-root');
    if (!root) return;
    const machines = (window.appState && window.appState.machines) || [];
    const selectedId = (window.appState && window.appState.selectedMachineId) || (machines[0] && machines[0].id) || '';
    const rawM = machines.find(m => m.id === selectedId) || machines[0] || null;
    const dev = window.CyberCapabilities ? window.CyberCapabilities.normalizeDevice(rawM) : null;

    if (!dev) {
      root.innerHTML = `<div class="card"><div class="card-body" style="padding:2rem; text-align:center; color:var(--text-muted);">No device selected or enrolled yet. Enroll a host via Installer Center.</div></div>`;
      return;
    }

    const scopeColor = dev.install_scope.includes('Administrator') ? '#22d3ee' : '#fbbf24';
    const staleWarn = dev.stale ? `<span class="badge" style="background:rgba(245,158,11,0.16); color:#fbbf24; font-size:0.7rem;">STALE / ${esc(dev.freshness)}</span>` : `<span class="badge badge-success" style="font-size:0.7rem;">FRESH · ${esc(dev.freshness)}</span>`;

    root.innerHTML = `
      <div class="card" style="border:1px solid rgba(56,189,248,0.35);">
        <div class="card-header" style="flex-wrap:wrap; gap:0.75rem;">
          <div>
            <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              <strong style="font-size:1.12rem;">${esc(dev.hostname)}</strong>
              <span class="badge badge-subtle">${esc(dev.platform.toUpperCase())} · ${esc(dev.distribution)} · ${esc(dev.arch)}</span>
              <span class="badge" style="border:1px solid ${scopeColor}; color:${scopeColor};">${esc(dev.install_scope)}</span>
              ${staleWarn}
            </div>
            <div style="font-family:var(--font-mono); font-size:0.74rem; color:var(--text-muted); margin-top:4px;">ID: ${esc(dev.id)} · VIP: ${esc(dev.virtual_ip || 'Unassigned')} · Agent: v${esc(dev.agent_version)}</div>
          </div>
          <div style="display:flex; gap:0.45rem; align-items:center; flex-wrap:wrap;">
            <select id="cvps-ws-device-sel" class="form-control" style="font-size:0.8rem; max-width:220px;" onchange="window.CyberDeviceWorkspace.open(this.value, '${esc(currentTab)}')">
              ${machines.map(m => `<option value="${esc(m.id)}" ${m.id === dev.id ? 'selected' : ''}>${esc(m.friendly_name || m.hostname || m.id)} (${esc(m.status)})</option>`).join('')}
            </select>
            <span class="badge badge-cyan">CPU ${dev.cpu_pct !== null ? esc(dev.cpu_pct) + '%' : '—'}</span>
            <span class="badge badge-violet">RAM ${dev.ram_pct !== null ? esc(dev.ram_pct) + '%' : '—'}</span>
          </div>
        </div>
        <div style="display:flex; gap:0.35rem; flex-wrap:wrap; padding:0.65rem 1.15rem; border-bottom:1px solid var(--border-subtle); background:rgba(2,6,23,0.25);">
          ${TABS.map(t => {
            const supported = !t.cap || dev.capabilities[t.cap];
            const active = currentTab === t.id;
            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-secondary'}" style="font-size:0.75rem; padding:0.32rem 0.65rem; opacity:${supported ? 1 : 0.45};" onclick="window.CyberDeviceWorkspace.switchTab('${esc(dev.id)}', '${t.id}')">${esc(t.label)}${supported ? '' : ' (N/A)'}</button>`;
          }).join('')}
        </div>
        <div class="card-body" id="cvps-ws-tab-body" style="min-height:240px;">Loading workspace tab...</div>
      </div>
    `;

    await renderTabBody(dev, currentTab);
  }

  async function renderTabBody(dev, tab) {
    const body = document.getElementById('cvps-ws-tab-body');
    if (!body) return;
    const def = TABS.find(t => t.id === tab) || TABS[0];
    if (def.cap && !dev.capabilities[def.cap]) {
      body.innerHTML = `<div style="padding:1.25rem; border:1px solid rgba(245,158,11,0.35); border-radius:8px; color:#fbbf24;"><strong>Capability Unavailable on ${esc(dev.platform.toUpperCase())}</strong><div style="font-size:0.82rem; margin-top:4px; color:var(--text-secondary);">The module "${esc(def.label)}" requires capability <code>${esc(def.cap)}</code>, which is not supported by this device platform (${esc(dev.distribution)}).</div></div>`;
      return;
    }

    if (tab === 'summary') {
      const capCards = Object.entries(dev.capabilities).map(([k, v]) => `
        <div style="padding:0.45rem 0.65rem; border:1px solid var(--border-subtle); border-radius:6px; display:flex; justify-content:space-between; font-size:0.76rem;">
          <span>${esc(k)}</span>
          <span style="font-weight:700; color:${v ? '#4ade80' : '#94a3b8'};">${v ? 'SUPPORTED' : 'UNSUPPORTED'}</span>
        </div>
      `).join('');
      body.innerHTML = `
        <div style="font-weight:700; margin-bottom:0.65rem;">Normalized Platform Capabilities (${esc(dev.platform)})</div>
        <div style="display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:0.5rem; margin-bottom:1rem;">${capCards}</div>
        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
          <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('connectivity')">Open Connection Center</button>
          <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('resilience')">Verify Tamper Integrity</button>
          <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('copilot')">Ask AI Copilot</button>
        </div>
      `;
      return;
    }

    if (tab === 'desktop') {
      body.innerHTML = `<div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;"><button class="btn btn-primary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('desktop')">Launch Interactive Remote Desktop</button><button class="btn btn-secondary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('sessions')">Manage RDP/User Sessions</button></div>`;
      return;
    }
    if (tab === 'terminal') {
      const shellMode = dev.platform === 'windows' ? 'PowerShell / CMD + SSH' : 'Linux Shell + SSH';
      body.innerHTML = `<div style="margin-bottom:0.75rem; font-size:0.82rem;">Active Terminal Engine: <strong>${esc(shellMode)}</strong></div><div style="display:flex; gap:0.6rem; flex-wrap:wrap;"><button class="btn btn-primary" onclick="window.openTerminalForMachine && openTerminalForMachine('${esc(dev.id)}')">Open Interactive Web Terminal</button><button class="btn btn-secondary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('connectivity')">Open Saved SSH Profiles</button><button class="btn btn-secondary" onclick="navigate('jobs')">View Persistent Jobs</button></div>`;
      return;
    }
    if (tab === 'files') {
      body.innerHTML = `<div style="display:flex; gap:0.6rem; flex-wrap:wrap;"><button class="btn btn-primary" onclick="window.openFileManagerForMachine && openFileManagerForMachine('${esc(dev.id)}')">Open Dual-Pane File Explorer</button></div>`;
      return;
    }
    if (tab === 'procs') {
      body.innerHTML = `<div style="display:flex; gap:0.6rem; flex-wrap:wrap;"><button class="btn btn-primary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('processes')">Process Tree</button><button class="btn btn-secondary" onclick="window.openServicesForMachine && openServicesForMachine('${esc(dev.id)}')">OS Services Control</button></div>`;
      return;
    }
    if (tab === 'hardware') {
      body.innerHTML = `<pre id="cvps-ws-hw-pre" style="font-size:0.76rem; background:rgba(2,6,23,0.5); padding:0.9rem; border-radius:8px; max-height:320px; overflow:auto;">Querying live hardware & connectivity routes...</pre>`;
      try {
        const [hw, routes] = await Promise.all([
          req(`/api/v1/hardware/${encodeURIComponent(dev.id)}/deep`).catch(e => ({ error: e.message })),
          req(`/api/v1/connectivity/${encodeURIComponent(dev.id)}/routes`).catch(e => ({ error: e.message }))
        ]);
        const pre = document.getElementById('cvps-ws-hw-pre');
        if (pre) pre.textContent = JSON.stringify({ hardware_deep: hw, routes }, null, 2);
      } catch (_) {}
      return;
    }
    if (tab === 'security') {
      body.innerHTML = `<div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.75rem;"><button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('security')">Security Center</button><button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('eventviewer')">${dev.platform === 'windows' ? 'Windows Event Viewer' : 'Linux Syslog / Journald'}</button></div><pre id="cvps-ws-sec-pre" style="font-size:0.76rem; background:rgba(2,6,23,0.5); padding:0.9rem; border-radius:8px; max-height:280px; overflow:auto;">Querying agent resilience...</pre>`;
      try {
        const res = await req(`/api/v1/resilience/${encodeURIComponent(dev.id)}/status`).catch(e => ({ error: e.message }));
        const pre = document.getElementById('cvps-ws-sec-pre');
        if (pre) pre.textContent = JSON.stringify(res, null, 2);
      } catch (_) {}
      return;
    }
    if (tab === 'registry') {
      body.innerHTML = `<button class="btn btn-primary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('registry')">Open Protected Windows Registry Browser</button>`;
      return;
    }
    if (tab === 'backups') {
      body.innerHTML = `<div style="display:flex; gap:0.6rem; flex-wrap:wrap;"><button class="btn btn-primary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('backups')">Manage Backups & Restore Points</button><button class="btn btn-secondary" onclick="window.appState.selectedMachineId='${esc(dev.id)}'; navigate('automation')">Manage Scheduled Automation</button></div>`;
    }
  }

  window.CyberDeviceWorkspace = {
    open,
    mount,
    switchTab(machineId, tab) {
      currentTab = tab;
      mount();
    }
  };
})();
