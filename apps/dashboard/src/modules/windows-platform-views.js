/**
 * CyberVPS Windows Platform - Unified Modular Views (Phase 10 + Phase 11 Hardened UI)
 * Renders live, API-backed interactive consoles for:
 * Session Manager, Process Tree, System Monitoring, Hardware, Network,
 * Firewall, Windows Security Center, Registry Manager, Event Viewer, Windows Update,
 * Backup & Restore, Automation Engine, Fleet Scale (1,000+), Agent Lifecycle.
 * Strictly zero hardcoded fake metrics; live machine selector sync, loading/empty/error states.
 */
(function () {
  function apiBase() {
    return (window.cvpsApi && typeof window.cvpsApi.getBaseUrl === 'function') ? (window.cvpsApi.getBaseUrl() || '') : '';
  }

  function apiHeaders(extra = {}) {
    const base = (window.cvpsApi && typeof window.cvpsApi.getHeaders === 'function')
      ? window.cvpsApi.getHeaders()
      : { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    return { ...base, ...extra };
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function toast(msg, kind = 'info') {
    if (typeof window.showToast === 'function') window.showToast(msg, kind);
    else console.log(`[WinPlatform:${kind}]`, msg);
  }

  async function req(urlPath, opts = {}) {
    const r = await fetch(`${apiBase()}${urlPath}`, {
      method: opts.method || 'GET',
      headers: apiHeaders(opts.headers || {}),
      body: opts.body
    });
    const text = await r.text();
    let json = {};
    try { json = JSON.parse(text || '{}'); } catch (_) { json = { raw: text }; }
    if (!r.ok) throw new Error(json.error || json.message || `HTTP ${r.status}`);
    return json;
  }

  function getMachines() {
    return (window.appState && Array.isArray(window.appState.machines)) ? window.appState.machines : [];
  }

  function renderSelectorOptions() {
    const machines = getMachines();
    return machines.length
      ? machines.map(m => `<option value="${esc(m.id)}">${esc(m.hostname || m.id)} (${esc(m.os || 'Host')} · ${esc(m.status || 'unknown')})</option>`).join('')
      : '<option value="">No enrolled machines</option>';
  }

  function machineSelectorHtml(selectId, onChangeExpr) {
    return `<select id="${selectId}" class="form-control" style="min-width:220px; font-size:0.82rem;" onchange="${onChangeExpr}">${renderSelectorOptions()}</select>`;
  }

  function syncSelectorAndPick(selectId) {
    const el = document.getElementById(selectId);
    const machines = getMachines();
    if (el) {
      const prev = el.value || (window.appState && window.appState.selectedMachineId) || '';
      el.innerHTML = renderSelectorOptions();
      if (prev && machines.some(m => m.id === prev)) {
        el.value = prev;
      } else if (machines[0]) {
        el.value = machines[0].id;
      }
      return el.value;
    }
    return (window.appState && window.appState.selectedMachineId) || (machines[0] ? machines[0].id : '');
  }

  function emptyStateHtml(msg) {
    return `<div style="padding:1rem; border-radius:8px; border:1px dashed var(--border-subtle); color:var(--text-muted); text-align:center; font-size:0.82rem;">${esc(msg || 'No enrolled devices found. Enroll a Windows host to manage it here.')}</div>`;
  }

  function shellCard(title, badgeText, selectId, reloadFn, bodyHtml) {
    return `
      <div class="card" style="border:1px solid rgba(56,189,248,0.28); background:var(--bg-surface);">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem;">
          <div>
            <div class="card-title" style="font-size:1.05rem;"><span>${title}</span> <span class="badge badge-cyan" style="font-size:0.7rem;">${badgeText}</span></div>
          </div>
          <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
            ${selectId ? machineSelectorHtml(selectId, reloadFn) : ''}
            <button type="button" class="btn btn-secondary" onclick="${reloadFn}">↻ Refresh</button>
          </div>
        </div>
        <div class="card-body">${bodyHtml}</div>
      </div>
    `;
  }

  window.WinPlatformViews = {
    async mountSessions() {
      const root = document.getElementById('sessions-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('👥 RDP & Interactive Session Manager', 'Windows / Linux', 'wp-sess-mach', 'window.WinPlatformViews.mountSessions()', `
          <div id="wp-sess-rdp-banner" style="margin-bottom:0.85rem; padding:0.75rem; border-radius:8px; border:1px solid var(--border-subtle); font-size:0.82rem;">Loading RDP configuration...</div>
          <div class="table-responsive"><table style="width:100%; font-size:0.8rem;">
            <thead><tr><th>Session ID</th><th>User</th><th>Name</th><th>State</th><th>Actions</th></tr></thead>
            <tbody id="wp-sess-body"></tbody>
          </table></div>
        `);
      }
      const mId = syncSelectorAndPick('wp-sess-mach');
      const banner = document.getElementById('wp-sess-rdp-banner');
      const tbody = document.getElementById('wp-sess-body');
      if (!mId) {
        if (banner) banner.innerHTML = emptyStateHtml('No machine selected.');
        if (tbody) tbody.innerHTML = '';
        return;
      }
      if (banner) banner.textContent = `Inspecting interactive & RDP sessions on ${mId}...`;
      try {
        const res = await req(`/api/v1/sessions/${encodeURIComponent(mId)}/inspect`);
        const rdp = res.rdp_config || {};
        if (banner) {
          banner.innerHTML = res.edition_limitation
            ? `<strong style="color:#f59e0b;">Edition Notice:</strong> ${esc(res.edition_limitation)}`
            : `Edition: <strong>${esc(rdp.edition || res.os || 'Host')}</strong> · RDP Enabled: <strong>${rdp.enabled ? 'Yes' : 'No'}</strong> · NLA Enforced: <strong>${rdp.nla_enforced ? 'Yes' : 'No'}</strong>`;
        }
        const list = res.sessions || [];
        tbody.innerHTML = list.length ? list.map(s => `
          <tr>
            <td><code>${esc(s.id)}</code></td>
            <td>${esc(s.user)}</td>
            <td>${esc(s.session_name)}</td>
            <td><span class="badge badge-subtle">${esc(s.state)}</span></td>
            <td style="display:flex; gap:0.35rem;">
              <button class="btn btn-secondary" style="font-size:0.72rem;" onclick="window.WinPlatformViews.sessionAction('${esc(mId)}','disconnect','${esc(s.id)}')">Disconnect</button>
              <button class="btn btn-secondary" style="font-size:0.72rem; color:#f87171;" onclick="window.WinPlatformViews.sessionAction('${esc(mId)}','logoff','${esc(s.id)}')">Logoff</button>
            </td>
          </tr>
        `).join('') : '<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:1rem;">No active desktop sessions reported.</td></tr>';
      } catch (err) {
        if (banner) banner.innerHTML = `<span style="color:#f87171;">Error loading sessions: ${esc(err.message)}</span>`;
        toast(err.message, 'warning');
      }
    },

    async sessionAction(mId, act, sessId) {
      if (act === 'logoff' && !confirm(`Confirm LOGOFF for session #${sessId}? Unsaved user work may be lost.`)) return;
      try {
        await req(`/api/v1/sessions/${encodeURIComponent(mId)}/${act}`, {
          method: 'POST', body: JSON.stringify({ session_id: sessId, confirm: act === 'logoff' })
        });
        toast(`Session #${sessId} ${act} succeeded`, 'success');
        this.mountSessions();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountProcesses() {
      const root = document.getElementById('processes-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('⚡ Process Tree & Protected System Guard', 'Live PID/PPID', 'wp-proc-mach', 'window.WinPlatformViews.mountProcesses()', `
          <div style="display:flex; gap:0.5rem; margin-bottom:0.75rem;">
            <input id="wp-proc-search" class="form-control" type="text" placeholder="Filter process name..." style="max-width:260px; font-size:0.8rem;" />
            <button class="btn btn-primary" onclick="window.WinPlatformViews.mountProcesses()" style="font-size:0.78rem;">Filter</button>
          </div>
          <div class="table-responsive"><table style="width:100%; font-size:0.79rem;">
            <thead><tr><th>PID</th><th>PPID</th><th>Process</th><th>Owner</th><th>RAM (MB)</th><th>Status / Action</th></tr></thead>
            <tbody id="wp-proc-body"></tbody>
          </table></div>
        `);
      }
      const mId = syncSelectorAndPick('wp-proc-mach');
      const tbody = document.getElementById('wp-proc-body');
      if (!mId) { if (tbody) tbody.innerHTML = `<tr><td colspan="6">${emptyStateHtml()}</td></tr>`; return; }
      const q = document.getElementById('wp-proc-search')?.value || '';
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="color:var(--text-muted); padding:0.75rem;">Loading process tree...</td></tr>';
      try {
        const res = await req(`/api/v1/processes/tree?machine_id=${encodeURIComponent(mId)}&search=${encodeURIComponent(q)}`);
        tbody.innerHTML = (res.processes || []).slice(0, 150).map(p => `
          <tr>
            <td><code>${esc(p.pid)}</code></td>
            <td><code>${esc(p.ppid)}</code></td>
            <td>${esc(p.name)}</td>
            <td>${esc(p.owner || '--')}</td>
            <td>${esc(p.memory_mb)} MB</td>
            <td>${p.critical ? '<span class="badge badge-warning">Protected Critical</span>' : `<button class="btn btn-secondary" style="font-size:0.7rem; color:#f87171;" onclick="window.WinPlatformViews.killProc('${esc(mId)}',${Number(p.pid)})">Terminate</button>`}</td>
          </tr>
        `).join('') || '<tr><td colspan="6">No processes matched.</td></tr>';
      } catch (err) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="color:#f87171;">${esc(err.message)}</td></tr>`;
        toast(err.message, 'warning');
      }
    },

    async killProc(mId, pid) {
      if (!confirm(`Confirm terminating PID ${pid}?`)) return;
      try {
        await req('/api/v1/processes/kill', { method: 'POST', body: JSON.stringify({ machine_id: mId, pid }) });
        toast(`Process ${pid} terminated`, 'success');
        this.mountProcesses();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountMonitoring() {
      const root = document.getElementById('monitoring-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('📈 Real-Time System Monitoring & Alert Rules', 'Live Telemetry', 'wp-mon-mach', 'window.WinPlatformViews.mountMonitoring()', `
          <div id="wp-mon-cards" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(175px,1fr)); gap:0.75rem; margin-bottom:1rem;"></div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem; align-items:center;">
            <input id="wp-rule-name" class="form-control" placeholder="Alert rule name" style="max-width:180px; font-size:0.78rem;" />
            <select id="wp-rule-metric" class="form-control" style="max-width:140px; font-size:0.78rem;"><option value="cpu_pct">CPU %</option><option value="ram_pct">RAM %</option><option value="disk_pct">Disk %</option></select>
            <input id="wp-rule-thresh" type="number" value="85" class="form-control" style="max-width:90px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.76rem;" onclick="window.WinPlatformViews.addThreshold()">+ Add Threshold Rule</button>
          </div>
          <div id="wp-mon-alerts" style="font-size:0.8rem;"></div>
        `);
      }
      const mId = syncSelectorAndPick('wp-mon-mach');
      const cards = document.getElementById('wp-mon-cards');
      if (!mId) { if (cards) cards.innerHTML = emptyStateHtml(); return; }
      if (cards) cards.innerHTML = '<div style="color:var(--text-muted); font-size:0.82rem;">Collecting live host metrics...</div>';
      try {
        const res = await req(`/api/v1/monitoring/${encodeURIComponent(mId)}/metrics`);
        const m = res.metrics || {};
        cards.innerHTML = [
          ['Health Score', `${m.health_score ?? '--'}/100`],
          ['CPU Usage', `${m.cpu_pct ?? 0}%`],
          ['RAM Usage', `${m.ram_pct ?? 0}%`],
          ['Disk Usage', `${m.disk_pct ?? 0}%`],
          ['Uptime', `${m.uptime_sec ?? 0}s`],
          ['Battery', m.battery ? `${m.battery.percent}%` : 'AC / N/A']
        ].map(([k, v]) => `<div class="card" style="padding:0.75rem;"><div style="font-size:0.72rem;color:var(--text-muted);">${k}</div><div style="font-size:1.25rem;font-weight:700;">${esc(v)}</div></div>`).join('');
        const hist = await req(`/api/v1/monitoring/${encodeURIComponent(mId)}/history`);
        document.getElementById('wp-mon-alerts').innerHTML = `Recorded samples: <strong>${(hist.history || []).length}</strong> · Triggered alerts: <strong>${(hist.alerts || []).length}</strong>`;
      } catch (err) {
        if (cards) cards.innerHTML = `<div style="color:#f87171;">${esc(err.message)}</div>`;
        toast(err.message, 'warning');
      }
    },

    async addThreshold() {
      const name = document.getElementById('wp-rule-name')?.value.trim() || 'High Metric';
      const metric = document.getElementById('wp-rule-metric')?.value || 'cpu_pct';
      const threshold = Number(document.getElementById('wp-rule-thresh')?.value || 85);
      try {
        await req('/api/v1/monitoring/thresholds', { method: 'POST', body: JSON.stringify({ name, metric, threshold }) });
        toast('Alert threshold saved', 'success');
        this.mountMonitoring();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountHardware() {
      const root = document.getElementById('hardware-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🖥️ Hardware Inventory & Physical Disks', 'CIM / WMI', 'wp-hw-mach', 'window.WinPlatformViews.mountHardware()', '<pre id="wp-hw-pre" style="font-size:0.8rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; overflow:auto;"></pre>');
      }
      const mId = syncSelectorAndPick('wp-hw-mach');
      const pre = document.getElementById('wp-hw-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = 'Querying WMI / CIM hardware inventory...';
      try {
        const res = await req(`/api/v1/hardware/${encodeURIComponent(mId)}`);
        pre.textContent = JSON.stringify(res.hardware || res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async mountNetwork() {
      const root = document.getElementById('network-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🌐 Network Adapters, Ping & Port Diagnostics', 'Win/Linux', 'wp-net-mach', 'window.WinPlatformViews.mountNetwork()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="wp-ping-host" class="form-control" value="1.1.1.1" placeholder="Host / IP" style="max-width:170px; font-size:0.8rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.runPing()">Ping Host</button>
            <input id="wp-port-chk" type="number" value="443" placeholder="Port" class="form-control" style="max-width:90px; font-size:0.8rem;" />
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.runPortCheck()">Check TCP Port</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.checkPubIp()">Public IP</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="navigate('bridge')">Port Bridge</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="navigate('vpn')">VPN Mesh</button>
          </div>
          <pre id="wp-net-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:380px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-net-mach');
      const pre = document.getElementById('wp-net-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = 'Loading network adapters and routing overview...';
      try {
        const res = await req(`/api/v1/network/${encodeURIComponent(mId)}/overview`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async runPing() {
      const mId = syncSelectorAndPick('wp-net-mach');
      const target = document.getElementById('wp-ping-host')?.value.trim() || '1.1.1.1';
      try {
        const res = await req(`/api/v1/network/${encodeURIComponent(mId)}/ping`, { method: 'POST', body: JSON.stringify({ target }) });
        document.getElementById('wp-net-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async runPortCheck() {
      const mId = syncSelectorAndPick('wp-net-mach');
      const host = document.getElementById('wp-ping-host')?.value.trim() || '127.0.0.1';
      const port = parseInt(document.getElementById('wp-port-chk')?.value || '443', 10);
      try {
        const res = await req(`/api/v1/network/${encodeURIComponent(mId)}/port-check`, { method: 'POST', body: JSON.stringify({ host, port }) });
        document.getElementById('wp-net-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async checkPubIp() {
      const mId = syncSelectorAndPick('wp-net-mach');
      try {
        const res = await req(`/api/v1/network/${encodeURIComponent(mId)}/public-ip`);
        toast(`Host Public IP: ${res.public_ip || 'unknown'}`, 'info');
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountFirewall() {
      const root = document.getElementById('firewall-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🧱 Windows Defender Firewall Manager', 'Profiles & Rules', 'wp-fw-mach', 'window.WinPlatformViews.mountFirewall()', `
          <div style="display:flex; gap:0.45rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="wp-fw-name" class="form-control" placeholder="Rule DisplayName" style="max-width:190px; font-size:0.78rem;" />
            <input id="wp-fw-port" type="number" placeholder="TCP Port" style="max-width:110px; font-size:0.78rem;" class="form-control" />
            <button class="btn btn-primary" style="font-size:0.76rem;" onclick="window.WinPlatformViews.fwManage('add')">+ Add Inbound Allow</button>
            <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.WinPlatformViews.fwManage('enable')">Enable Rule</button>
            <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.WinPlatformViews.fwManage('disable')">Disable Rule</button>
            <button class="btn btn-secondary" style="font-size:0.76rem; color:#f87171;" onclick="window.WinPlatformViews.fwManage('remove')">Remove Rule</button>
          </div>
          <pre id="wp-fw-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:380px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-fw-mach');
      const pre = document.getElementById('wp-fw-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = 'Loading Windows Defender Firewall status...';
      try {
        const res = await req(`/api/v1/firewall/${encodeURIComponent(mId)}/status`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async fwManage(action) {
      const mId = syncSelectorAndPick('wp-fw-mach');
      const name = document.getElementById('wp-fw-name')?.value.trim();
      const port = parseInt(document.getElementById('wp-fw-port')?.value || '0', 10);
      if (!name) return toast('Rule name is required', 'warning');
      if (action === 'add' && (!port || port < 1 || port > 65535)) return toast('Valid TCP port required to add rule', 'warning');
      if (action === 'remove' && !confirm(`Confirm removing firewall rule '${name}'?`)) return;
      try {
        await req(`/api/v1/firewall/${encodeURIComponent(mId)}/rules`, { method: 'POST', body: JSON.stringify({ action, name, port }) });
        toast(`Firewall rule '${name}' -> ${action} applied`, 'success');
        this.mountFirewall();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountSecurityCenter() {
      const root = document.getElementById('security-center-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🛡️ Windows Security Center & Host Posture', 'Defender, Accounts & Agent SHA-256', 'wp-sec-mach', 'window.WinPlatformViews.mountSecurityCenter()', `
          <pre id="wp-sec-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:360px; overflow:auto;">Select an enrolled Windows host to inspect Defender, Local Users/Groups, Certificates, and Agent Integrity.</pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-sec-mach');
      const pre = document.getElementById('wp-sec-pre');
      if (!mId) return;
      if (pre) pre.textContent = `Scanning Security Center posture on ${mId}...`;
      try {
        const res = await req(`/api/v1/security/${encodeURIComponent(mId)}/center`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
      }
    },

    async mountRegistry() {
      const root = document.getElementById('registry-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🗝️ Controlled Windows Registry Manager', 'Safe Pre-Edit Backup', 'wp-reg-mach', 'window.WinPlatformViews.mountRegistry()', `
          <div style="display:flex; gap:0.5rem; margin-bottom:0.8rem; flex-wrap:wrap;">
            <input id="wp-reg-path" class="form-control" value="HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion" style="flex:1; min-width:260px; font-size:0.8rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.mountRegistry()">Browse Key</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.regExport()">Export Key</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.regSnapshots()">Snapshots</button>
          </div>
          <div style="display:flex; gap:0.45rem; flex-wrap:wrap; margin-bottom:0.8rem; padding:0.65rem; border:1px solid var(--border-subtle); border-radius:8px;">
            <input id="wp-reg-vname" class="form-control" placeholder="Value Name" style="max-width:160px; font-size:0.78rem;" />
            <input id="wp-reg-vdata" class="form-control" placeholder="Value Data" style="max-width:190px; font-size:0.78rem;" />
            <button class="btn btn-secondary" style="font-size:0.76rem; color:#f59e0b;" onclick="window.WinPlatformViews.regSet()">Set Value (Auto-Backup)</button>
            <input id="wp-reg-snapid" class="form-control" placeholder="Snapshot ID to Restore" style="max-width:170px; font-size:0.78rem;" />
            <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.WinPlatformViews.regRestore()">Restore Snapshot</button>
          </div>
          <pre id="wp-reg-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:360px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-reg-mach');
      const pre = document.getElementById('wp-reg-pre');
      const keyPath = document.getElementById('wp-reg-path')?.value.trim() || 'HKLM\\SOFTWARE';
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = `Reading registry key ${keyPath}...`;
      try {
        const res = await req(`/api/v1/registry/${encodeURIComponent(mId)}/browse?path=${encodeURIComponent(keyPath)}`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async regExport() {
      const mId = syncSelectorAndPick('wp-reg-mach');
      const keyPath = document.getElementById('wp-reg-path')?.value.trim() || 'HKLM\\SOFTWARE';
      try {
        const res = await req(`/api/v1/registry/${encodeURIComponent(mId)}/export?path=${encodeURIComponent(keyPath)}`);
        document.getElementById('wp-reg-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async regSnapshots() {
      const mId = syncSelectorAndPick('wp-reg-mach');
      try {
        const res = await req(`/api/v1/registry/${encodeURIComponent(mId)}/snapshots`);
        document.getElementById('wp-reg-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async regSet() {
      const mId = syncSelectorAndPick('wp-reg-mach');
      const path = document.getElementById('wp-reg-path')?.value.trim();
      const value_name = document.getElementById('wp-reg-vname')?.value.trim();
      const value_data = document.getElementById('wp-reg-vdata')?.value ?? '';
      if (!path || !value_name) return toast('Key path and Value Name required', 'warning');
      if (!confirm(`Confirm Registry modification on '${path}\\${value_name}'? A pre-edit backup snapshot will be created.`)) return;
      try {
        const r = await req(`/api/v1/registry/${encodeURIComponent(mId)}/set`, { method: 'POST', body: JSON.stringify({ path, value_name, value_data, confirm: true }) });
        toast(`Saved (snapshot ${r.snapshot_id})`, 'success');
        if (document.getElementById('wp-reg-snapid')) document.getElementById('wp-reg-snapid').value = r.snapshot_id || '';
        this.mountRegistry();
      } catch (err) { toast(err.message, 'error'); }
    },

    async regRestore() {
      const mId = syncSelectorAndPick('wp-reg-mach');
      const snapshot_id = document.getElementById('wp-reg-snapid')?.value.trim();
      if (!snapshot_id) return toast('Snapshot ID required', 'warning');
      if (!confirm(`Confirm restoring registry snapshot '${snapshot_id}'?`)) return;
      try {
        const r = await req(`/api/v1/registry/${encodeURIComponent(mId)}/restore`, { method: 'POST', body: JSON.stringify({ snapshot_id, confirm: true }) });
        toast(`Snapshot restored (${r.result?.restored_count ?? 0} values)`, 'success');
        this.mountRegistry();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountEventViewer() {
      const root = document.getElementById('eventviewer-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('📜 Remote Windows Event Viewer', 'Application/System/Security', 'wp-ev-mach', 'window.WinPlatformViews.mountEventViewer()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.8rem;">
            <select id="wp-ev-log" class="form-control" style="max-width:190px; font-size:0.78rem;">
              <option value="System">System</option><option value="Application">Application</option>
              <option value="Security">Security</option><option value="Setup">Setup</option>
              <option value="Microsoft-Windows-PowerShell/Operational">PowerShell</option>
            </select>
            <input id="wp-ev-search" class="form-control" placeholder="Search message..." style="max-width:200px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.mountEventViewer()">Query Events</button>
          </div>
          <pre id="wp-ev-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:380px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-ev-mach');
      const pre = document.getElementById('wp-ev-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      const log = document.getElementById('wp-ev-log')?.value || 'System';
      const search = document.getElementById('wp-ev-search')?.value || '';
      if (pre) pre.textContent = `Querying ${log} events on ${mId}...`;
      try {
        const res = await req(`/api/v1/eventviewer/${encodeURIComponent(mId)}/logs?log_name=${encodeURIComponent(log)}&search=${encodeURIComponent(search)}`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async mountUpdates() {
      const root = document.getElementById('updates-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🔄 Windows Update Manager', 'HotFix & WUA COM', 'wp-upd-mach', 'window.WinPlatformViews.mountUpdates()', `
          <div style="margin-bottom:0.8rem; display:flex; gap:0.5rem;">
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.installUpdates()">Trigger Authorized Install (No Auto-Reboot)</button>
          </div>
          <pre id="wp-upd-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:380px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-upd-mach');
      const pre = document.getElementById('wp-upd-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = 'Querying installed HotFixes & WUA pending updates...';
      try {
        const res = await req(`/api/v1/updates/${encodeURIComponent(mId)}/status`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async installUpdates() {
      const mId = syncSelectorAndPick('wp-upd-mach');
      if (!confirm(`Trigger authorized Windows Update installation on '${mId}'?`)) return;
      try {
        const res = await req(`/api/v1/updates/${encodeURIComponent(mId)}/install`, { method: 'POST', body: JSON.stringify({ schedule_reboot: false }) });
        toast(`Update status: ${res.status || 'checked'} (matched: ${res.matched_count ?? 0})`, 'success');
        this.mountUpdates();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountBackups() {
      const root = document.getElementById('backups-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('💾 Host Backup & Restore Manager', 'ZIP + SHA-256 Verified', 'wp-bkp-mach', 'window.WinPlatformViews.mountBackups()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="wp-bkp-name" class="form-control" placeholder="Backup Name" style="max-width:170px; font-size:0.78rem;" />
            <input id="wp-bkp-paths" class="form-control" placeholder="Path to backup (e.g. C:\\Configs)" style="flex:1; min-width:220px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.createBackup()">Create Verified Backup</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.pruneBackups()">Prune (Keep 5)</button>
          </div>
          <div class="table-responsive"><table style="width:100%; font-size:0.79rem;">
            <thead><tr><th>ID</th><th>Name</th><th>Size</th><th>SHA-256</th><th>Actions</th></tr></thead>
            <tbody id="wp-bkp-body"></tbody>
          </table></div>
        `);
      }
      const mId = syncSelectorAndPick('wp-bkp-mach');
      const tbody = document.getElementById('wp-bkp-body');
      if (!mId) { if (tbody) tbody.innerHTML = `<tr><td colspan="5">${emptyStateHtml()}</td></tr>`; return; }
      if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="color:var(--text-muted); padding:0.75rem;">Loading backups...</td></tr>';
      try {
        const res = await req(`/api/v1/backups/${encodeURIComponent(mId)}/list`);
        const list = res.backups || [];
        tbody.innerHTML = list.length ? list.map(b => `
          <tr>
            <td><code>${esc(b.id)}</code></td>
            <td>${esc(b.name)}</td>
            <td>${esc(b.size_bytes)} B</td>
            <td><code>${esc(String(b.sha256 || '').slice(0, 14))}...</code></td>
            <td style="display:flex; gap:0.35rem; flex-wrap:wrap;">
              <button class="btn btn-secondary" style="font-size:0.72rem;" onclick="window.WinPlatformViews.verifyBackup('${esc(mId)}','${esc(b.id)}')">Verify SHA-256</button>
              <button class="btn btn-secondary" style="font-size:0.72rem;" onclick="window.open('${apiBase()}/api/v1/backups/${encodeURIComponent(mId)}/download?backup_id=${encodeURIComponent(b.id)}','_blank')">Download</button>
              <button class="btn btn-secondary" style="font-size:0.72rem; color:#f59e0b;" onclick="window.WinPlatformViews.restoreBackup('${esc(mId)}','${esc(b.id)}')">Restore</button>
            </td>
          </tr>
        `).join('') : '<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:1rem;">No backups created yet for this host.</td></tr>';
      } catch (err) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="5" style="color:#f87171;">${esc(err.message)}</td></tr>`;
        toast(err.message, 'warning');
      }
    },

    async createBackup() {
      const mId = syncSelectorAndPick('wp-bkp-mach');
      const name = document.getElementById('wp-bkp-name')?.value.trim() || 'host_snapshot';
      const paths = (document.getElementById('wp-bkp-paths')?.value || '').split(',').map(x => x.trim()).filter(Boolean);
      if (!paths.length) return toast('Specify at least one path to back up', 'warning');
      try {
        await req(`/api/v1/backups/${encodeURIComponent(mId)}/create`, { method: 'POST', body: JSON.stringify({ name, paths }) });
        toast('Backup snapshot created and SHA-256 verified', 'success');
        this.mountBackups();
      } catch (err) { toast(err.message, 'error'); }
    },

    async verifyBackup(mId, bId) {
      try {
        const res = await req(`/api/v1/backups/${encodeURIComponent(mId)}/verify`, { method: 'POST', body: JSON.stringify({ backup_id: bId }) });
        toast(`Backup ${bId} intact=${res.intact}`, res.intact ? 'success' : 'error');
      } catch (err) { toast(err.message, 'error'); }
    },

    async restoreBackup(mId, bId) {
      const dst = prompt('Destination directory to restore into:');
      if (!dst) return;
      if (!confirm(`Confirm restoring backup ${bId} to '${dst}'?`)) return;
      try {
        const res = await req(`/api/v1/backups/${encodeURIComponent(mId)}/restore`, { method: 'POST', body: JSON.stringify({ backup_id: bId, destination: dst, confirm: true }) });
        toast(`Restored ${res.restored_entries ?? 0} entries`, 'success');
      } catch (err) { toast(err.message, 'error'); }
    },

    async pruneBackups() {
      const mId = syncSelectorAndPick('wp-bkp-mach');
      if (!confirm('Prune older backups and keep only the latest 5?')) return;
      try {
        const res = await req(`/api/v1/backups/${encodeURIComponent(mId)}/prune`, { method: 'POST', body: JSON.stringify({ keep_latest: 5 }) });
        toast(`Pruned ${res.deleted_count} backups`, 'info');
        this.mountBackups();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountAutomation() {
      const root = document.getElementById('automation-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🤖 Windows Automation Engine', 'Jobs & Task Scheduler', 'wp-auto-mach', 'window.WinPlatformViews.mountAutomation()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="wp-auto-name" class="form-control" placeholder="Job Name" style="max-width:155px; font-size:0.78rem;" />
            <select id="wp-auto-type" class="form-control" style="max-width:145px; font-size:0.78rem;">
              <option value="script">PowerShell Script</option><option value="disk_monitor">Disk Monitor</option>
              <option value="app_health">App Crash Health</option><option value="update">Update Status</option>
              <option value="windows_schtask">Sync schtasks</option>
            </select>
            <input id="wp-auto-cmd" class="form-control" placeholder="Command (for script)" style="flex:1; min-width:190px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.addAutoJob()">+ Add Job</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.loadSchtasks()">Inspect Windows schtasks</button>
          </div>
          <div class="table-responsive"><table style="width:100%; font-size:0.79rem; margin-bottom:0.75rem;">
            <thead><tr><th>ID</th><th>Name</th><th>Type</th><th>Actions</th></tr></thead>
            <tbody id="wp-auto-body"></tbody>
          </table></div>
          <pre id="wp-auto-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:260px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelectorAndPick('wp-auto-mach');
      const tbody = document.getElementById('wp-auto-body');
      try {
        const res = await req(`/api/v1/automation/jobs${mId ? '?machine_id=' + encodeURIComponent(mId) : ''}`);
        const jobs = res.jobs || [];
        if (tbody) {
          tbody.innerHTML = jobs.length ? jobs.map(j => `
            <tr>
              <td><code>${esc(j.id)}</code></td>
              <td>${esc(j.name)}</td>
              <td><span class="badge badge-subtle">${esc(j.job_type)}</span></td>
              <td style="display:flex; gap:0.35rem;">
                <button class="btn btn-primary" style="font-size:0.72rem;" onclick="window.WinPlatformViews.runAutoJob('${esc(j.id)}')">Run Now</button>
                <button class="btn btn-secondary" style="font-size:0.72rem;" onclick="window.WinPlatformViews.autoHistory('${esc(j.id)}')">History</button>
                <button class="btn btn-secondary" style="font-size:0.72rem; color:#f87171;" onclick="window.WinPlatformViews.deleteAutoJob('${esc(j.id)}')">Delete</button>
              </td>
            </tr>
          `).join('') : '<tr><td colspan="4" style="text-align:center; color:var(--text-muted); padding:0.75rem;">No automation jobs configured.</td></tr>';
        }
        document.getElementById('wp-auto-pre').textContent = JSON.stringify({ recent_runs: res.recent_runs || [] }, null, 2);
      } catch (err) { toast(err.message, 'warning'); }
    },

    async addAutoJob() {
      const mId = syncSelectorAndPick('wp-auto-mach');
      const name = document.getElementById('wp-auto-name')?.value.trim() || 'Health Check';
      const job_type = document.getElementById('wp-auto-type')?.value || 'script';
      const cmd = document.getElementById('wp-auto-cmd')?.value.trim() || 'Write-Output "OK"';
      try {
        await req('/api/v1/automation/jobs', { method: 'POST', body: JSON.stringify({ name, machine_id: mId, job_type, payload: { command: cmd } }) });
        toast('Automation job created', 'success');
        this.mountAutomation();
      } catch (err) { toast(err.message, 'error'); }
    },

    async runAutoJob(jobId) {
      const mId = syncSelectorAndPick('wp-auto-mach');
      try {
        const res = await req(`/api/v1/automation/jobs/${encodeURIComponent(jobId)}/run`, { method: 'POST', body: JSON.stringify({ machine_id: mId }) });
        toast(`Job run ${res.run?.status || 'completed'}`, 'success');
        document.getElementById('wp-auto-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async autoHistory(jobId) {
      try {
        const res = await req(`/api/v1/automation/jobs/${encodeURIComponent(jobId)}/history`);
        document.getElementById('wp-auto-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async deleteAutoJob(jobId) {
      if (!confirm(`Delete automation job '${jobId}'?`)) return;
      try {
        await req(`/api/v1/automation/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
        toast('Job deleted', 'info');
        this.mountAutomation();
      } catch (err) { toast(err.message, 'error'); }
    },

    async loadSchtasks() {
      const mId = syncSelectorAndPick('wp-auto-mach');
      if (!mId) return;
      try {
        const res = await req(`/api/v1/automation/schtasks?machine_id=${encodeURIComponent(mId)}`);
        document.getElementById('wp-auto-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountAgents() {
      const root = document.getElementById('agents-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = shellCard('🛰️ Agent Lifecycle, Diagnostics & OTA Rollback', 'Fleet Control', 'wp-ag-mach', 'window.WinPlatformViews.mountAgents()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.WinPlatformViews.loadDiag()">📦 Export Diagnostics Bundle</button>
            <button class="btn btn-secondary" style="font-size:0.78rem; color:#f59e0b;" onclick="window.WinPlatformViews.rollbackAgent()">⏪ OTA Rollback</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="navigate('recovery')">Recovery Registry</button>
          </div>
          <pre id="wp-ag-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:360px; overflow:auto;"></pre>
        `);
      }
      await this.loadDiag();
    },

    async loadDiag() {
      const mId = syncSelectorAndPick('wp-ag-mach');
      const pre = document.getElementById('wp-ag-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      if (pre) pre.textContent = `Generating diagnostics bundle for ${mId}...`;
      try {
        const res = await req(`/api/v1/agents/${encodeURIComponent(mId)}/diagnostics-bundle`);
        pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (pre) pre.textContent = `Error: ${err.message}`;
        toast(err.message, 'warning');
      }
    },

    async rollbackAgent() {
      const mId = syncSelectorAndPick('wp-ag-mach');
      if (!confirm(`Confirm OTA rollback on agent '${mId}'?`)) return;
      try {
        const res = await req('/api/v1/fleet/ota-rollback', { method: 'POST', body: JSON.stringify({ machine_id: mId, confirm: true }) });
        toast(`Rollback status: ${JSON.stringify(res)}`, 'info');
      } catch (err) { toast(err.message, 'error'); }
    }
  };
})();
