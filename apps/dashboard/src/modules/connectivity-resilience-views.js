/**
 * CyberVPS Phases 12-13 & 5-in-1 UI Module:
 * - Connection Center (Protocol Matrix, 4-Path Orchestrator, SSH Profiles/Known-Hosts/Tunnels, Persistent Jobs)
 * - Agent Resilience Center (Safe Mode / Boot Detection, Canonical SHA-256 & ACL Audit, Repair, Managed Uninstall)
 * - AI Remote Copilot (Read-Only Live Diagnostics + Preview Scripts)
 * - Multi-PC Wall (Live 4/9/16 Tile Fleet Grid)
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
    else console.log(`[Cyber5in1:${kind}]`, msg);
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

  function syncSelector(selectId) {
    const el = document.getElementById(selectId);
    const machines = getMachines();
    if (el) {
      const prev = el.value || (window.appState && window.appState.selectedMachineId) || '';
      el.innerHTML = renderSelectorOptions();
      if (prev && machines.some(m => m.id === prev)) el.value = prev;
      else if (machines[0]) el.value = machines[0].id;
      return el.value;
    }
    return (window.appState && window.appState.selectedMachineId) || (machines[0] ? machines[0].id : '');
  }

  function cardWrap(title, badge, selectId, reloadFn, bodyHtml) {
    return `
      <div class="card" style="border:1px solid rgba(34,211,238,0.3); background:var(--bg-surface);">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem;">
          <div class="card-title" style="font-size:1.05rem;"><span>${title}</span> <span class="badge badge-cyan" style="font-size:0.7rem;">${badge}</span></div>
          <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
            ${selectId ? `<select id="${selectId}" class="form-control" style="min-width:220px; font-size:0.82rem;" onchange="${reloadFn}">${renderSelectorOptions()}</select>` : ''}
            <button type="button" class="btn btn-secondary" onclick="${reloadFn}">↻ Refresh</button>
          </div>
        </div>
        <div class="card-body">${bodyHtml}</div>
      </div>
    `;
  }

  window.Cyber5in1Views = {
    async mountConnectivity() {
      const root = document.getElementById('connectivity-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = cardWrap('🔗 Universal Connection Center & SSH', '4-Path Orchestrator', 'c5-conn-mach', 'window.Cyber5in1Views.mountConnectivity()', `
          <div id="c5-conn-routes" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:0.75rem; margin-bottom:1rem;"></div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem; padding:0.7rem; border:1px solid var(--border-subtle); border-radius:8px;">
            <input id="c5-ssh-name" class="form-control" placeholder="SSH Profile Name" style="max-width:150px; font-size:0.78rem;" />
            <input id="c5-ssh-host" class="form-control" placeholder="Host / IP" style="max-width:150px; font-size:0.78rem;" />
            <input id="c5-ssh-port" type="number" value="22" class="form-control" style="max-width:75px; font-size:0.78rem;" />
            <input id="c5-ssh-user" class="form-control" value="Administrator" style="max-width:120px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.saveSshProfile()">+ Save SSH Profile</button>
            <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.probeHostKey()">Verify Host Key</button>
            <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.triggerFailover()">⚡ Switch Route</button>
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="c5-job-cmd" class="form-control" placeholder="Durable background PowerShell command (survives disconnect)" style="flex:1; min-width:240px; font-size:0.78rem;" />
            <button class="btn btn-primary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.startDurableJob()">▶ Start Persistent Job</button>
          </div>
          <pre id="c5-conn-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:360px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelector('c5-conn-mach');
      const routesEl = document.getElementById('c5-conn-routes');
      const pre = document.getElementById('c5-conn-pre');
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      try {
        const [rRoutes, rProtos, rProf, rJobs] = await Promise.all([
          req(`/api/v1/connectivity/${encodeURIComponent(mId)}/routes`),
          req(`/api/v1/connectivity/${encodeURIComponent(mId)}/protocols`).catch(e => ({ error: e.message })),
          req('/api/v1/ssh/profiles').catch(() => ({ profiles: [] })),
          req(`/api/v1/jobs?machine_id=${encodeURIComponent(mId)}`).catch(() => ({ jobs: [] }))
        ]);
        if (routesEl) {
          routesEl.innerHTML = (rRoutes.paths || []).map(p => `
            <div class="card" style="padding:0.7rem; border:1px solid ${p.healthy ? 'rgba(34,197,94,0.4)' : 'rgba(148,163,184,0.2)'};">
              <div style="font-size:0.74rem; color:var(--text-muted);">${esc(p.label)}</div>
              <div style="font-weight:700; margin:0.25rem 0; color:${p.healthy ? '#4ade80' : '#94a3b8'};">${p.healthy ? 'HEALTHY' : 'STANDBY / UNAVAILABLE'}${p.route_id === rRoutes.active_route_id ? ' ★ ACTIVE' : ''}</div>
              <div style="font-size:0.72rem; word-break:break-all;">${esc(p.endpoint)}</div>
            </div>
          `).join('');
        }
        if (pre) pre.textContent = JSON.stringify({ protocols: rProtos.protocols || rProtos, ssh_profiles: rProf.profiles || [], persistent_jobs: rJobs.jobs || [] }, null, 2);
      } catch (err) { toast(err.message, 'warning'); }
    },

    async saveSshProfile() {
      const mId = syncSelector('c5-conn-mach');
      const name = document.getElementById('c5-ssh-name')?.value.trim() || 'SSH Host';
      const host = document.getElementById('c5-ssh-host')?.value.trim();
      const port = parseInt(document.getElementById('c5-ssh-port')?.value || '22', 10);
      const username = document.getElementById('c5-ssh-user')?.value.trim() || 'Administrator';
      if (!host) return toast('Target host/IP required', 'warning');
      try {
        await req('/api/v1/ssh/profiles', { method: 'POST', body: JSON.stringify({ machine_id: mId, name, host, port, username }) });
        toast(`SSH profile '${name}' saved`, 'success');
        this.mountConnectivity();
      } catch (err) { toast(err.message, 'error'); }
    },

    async probeHostKey() {
      const mId = syncSelector('c5-conn-mach');
      const host = document.getElementById('c5-ssh-host')?.value.trim() || '127.0.0.1';
      const port = parseInt(document.getElementById('c5-ssh-port')?.value || '22', 10);
      try {
        const res = await req('/api/v1/ssh/host-key/probe', { method: 'POST', body: JSON.stringify({ machine_id: mId, host, port }) });
        document.getElementById('c5-conn-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async triggerFailover() {
      const mId = syncSelector('c5-conn-mach');
      try {
        const res = await req(`/api/v1/connectivity/${encodeURIComponent(mId)}/failover`, { method: 'POST', body: JSON.stringify({}) });
        toast(`Active route switched to ${res.switched_to}`, 'info');
        this.mountConnectivity();
      } catch (err) { toast(err.message, 'warning'); }
    },

    async startDurableJob() {
      const mId = syncSelector('c5-conn-mach');
      const command = document.getElementById('c5-job-cmd')?.value.trim();
      if (!command) return toast('Command required', 'warning');
      try {
        const res = await req('/api/v1/jobs', { method: 'POST', body: JSON.stringify({ machine_id: mId, command, idempotency_key: 'ui_' + Date.now() }) });
        toast(`Persistent job ${res.job.id} started`, 'success');
        this.mountConnectivity();
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountResilience() {
      const root = document.getElementById('resilience-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = cardWrap('🛡️ Agent Resilience, Safe Mode & Tamper Protection', 'Phase 13 Self-Healing', 'c5-res-mach', 'window.Cyber5in1Views.mountResilience()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.Cyber5in1Views.verifyIntegrity()">🔍 Verify Binary & ACL Integrity</button>
            <button class="btn btn-secondary" style="font-size:0.78rem;" onclick="window.Cyber5in1Views.triggerRepair()">🛠️ Canonical Repair</button>
            <button class="btn btn-secondary" style="font-size:0.78rem; color:#f59e0b;" onclick="window.Cyber5in1Views.mintUninstallToken()">🔑 Issue Uninstall Auth Token</button>
          </div>
          <pre id="c5-res-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:260px; overflow:auto; margin-bottom:1rem;"></pre>
          <div style="padding:0.9rem; border:1px solid rgba(56,189,248,0.3); border-radius:10px; background:rgba(15,23,42,0.5);">
            <div style="font-weight:700; margin-bottom:0.65rem; font-size:0.95rem;">📦 One-Click &amp; Enterprise Installer Generator (No Permanent Embedded Secrets)</div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.65rem;">
              <input id="c5-inst-org" class="form-control" value="default" placeholder="Org ID" style="max-width:120px; font-size:0.78rem;" />
              <input id="c5-inst-grp" class="form-control" value="windows-fleet" placeholder="Device Group" style="max-width:140px; font-size:0.78rem;" />
              <select id="c5-inst-scope" class="form-control" style="max-width:165px; font-size:0.78rem;">
                <option value="auto">Scope: Auto (Standard First)</option>
                <option value="user">Scope: Per-User (No UAC)</option>
                <option value="machine">Scope: Machine (Admin)</option>
              </select>
              <select id="c5-inst-arch" class="form-control" style="max-width:100px; font-size:0.78rem;">
                <option value="x64">x64</option>
                <option value="arm64">ARM64</option>
              </select>
              <button class="btn btn-primary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.mintActivationCode()">🎟️ Mint 1-Time Code</button>
              <button class="btn btn-secondary" style="font-size:0.76rem;" onclick="window.Cyber5in1Views.generateInstaller()">⚡ Generate Installer</button>
            </div>
            <pre id="c5-inst-pre" style="font-size:0.76rem; background:rgba(2,6,23,0.6); padding:0.75rem; border-radius:6px; max-height:220px; overflow:auto;">Loading installer release status...</pre>
          </div>
        `);
      }
      const mId = syncSelector('c5-res-mach');
      const pre = document.getElementById('c5-res-pre');
      this.loadInstallerStatus();
      if (!mId) { if (pre) pre.textContent = 'No enrolled machines.'; return; }
      try {
        const res = await req(`/api/v1/resilience/${encodeURIComponent(mId)}/status`);
        if (pre) pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) { if (pre) pre.textContent = err.message; }
    },

    async loadInstallerStatus() {
      const pre = document.getElementById('c5-inst-pre');
      if (!pre) return;
      try {
        const [rel, st] = await Promise.all([
          req('/api/v1/installer/releases').catch(e => ({ error: e.message })),
          req('/api/v1/installer/status').catch(e => ({ error: e.message }))
        ]);
        pre.textContent = JSON.stringify({ releases: rel.release, deployed_devices: st.devices }, null, 2);
      } catch (err) { pre.textContent = err.message; }
    },

    async mintActivationCode() {
      const org_id = document.getElementById('c5-inst-org')?.value.trim() || 'default';
      const device_group = document.getElementById('c5-inst-grp')?.value.trim() || 'default';
      const scope_policy = document.getElementById('c5-inst-scope')?.value || 'auto';
      try {
        const res = await req('/api/v1/installer/codes', { method: 'POST', body: JSON.stringify({ org_id, device_group, scope_policy }) });
        document.getElementById('c5-inst-pre').textContent = JSON.stringify(res, null, 2);
        toast(`1-Time Activation Code: ${res.enrollment_code}`, 'success');
      } catch (err) { toast(err.message, 'error'); }
    },

    async generateInstaller() {
      const org_id = document.getElementById('c5-inst-org')?.value.trim() || 'default';
      const device_group = document.getElementById('c5-inst-grp')?.value.trim() || 'default';
      const preferred_scope = document.getElementById('c5-inst-scope')?.value || 'auto';
      const arch = document.getElementById('c5-inst-arch')?.value || 'x64';
      try {
        const res = await req('/api/v1/installer/generate', { method: 'POST', body: JSON.stringify({ org_id, device_group, preferred_scope, arch }) });
        document.getElementById('c5-inst-pre').textContent = JSON.stringify(res.installer, null, 2);
        toast('Preconfigured installer generated (short-lived token)', 'success');
      } catch (err) { toast(err.message, 'error'); }
    },

    async verifyIntegrity() {
      const mId = syncSelector('c5-res-mach');
      try {
        const res = await req(`/api/v1/resilience/${encodeURIComponent(mId)}/verify-integrity`, { method: 'POST', body: JSON.stringify({}) });
        document.getElementById('c5-res-pre').textContent = JSON.stringify(res, null, 2);
        toast(res.integrity_healthy ? 'Canonical integrity verified' : 'Integrity anomalies detected!', res.integrity_healthy ? 'success' : 'warning');
      } catch (err) { toast(err.message, 'error'); }
    },

    async triggerRepair() {
      const mId = syncSelector('c5-res-mach');
      try {
        const res = await req(`/api/v1/resilience/${encodeURIComponent(mId)}/repair`, { method: 'POST', body: JSON.stringify({}) });
        document.getElementById('c5-res-pre').textContent = JSON.stringify(res, null, 2);
      } catch (err) { toast(err.message, 'error'); }
    },

    async mintUninstallToken() {
      const mId = syncSelector('c5-res-mach');
      if (!confirm(`Issue a 5-minute single-use uninstall authorization token for '${mId}'?`)) return;
      try {
        const res = await req(`/api/v1/resilience/${encodeURIComponent(mId)}/uninstall-token`, { method: 'POST', body: JSON.stringify({}) });
        document.getElementById('c5-res-pre').textContent = JSON.stringify(res, null, 2);
        toast('Single-use uninstall token issued & audited', 'warning');
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountCopilot() {
      const root = document.getElementById('copilot-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = cardWrap('🧠 AI Remote Copilot (Read-Only Diagnostics)', 'Approval-Gated', 'c5-cop-mach', 'window.Cyber5in1Views.mountCopilot()', `
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <input id="c5-cop-prompt" class="form-control" value="Why is this Windows host slow? Diagnose CPU, RAM, Disk, and System errors." style="flex:1; min-width:260px; font-size:0.8rem;" />
            <button class="btn btn-primary" style="font-size:0.78rem;" onclick="window.Cyber5in1Views.runDiagnose()">✨ Run Read-Only Diagnosis</button>
          </div>
          <pre id="c5-cop-pre" style="font-size:0.78rem; background:rgba(2,6,23,0.5); padding:1rem; border-radius:8px; max-height:380px; overflow:auto;"></pre>
        `);
      }
      const mId = syncSelector('c5-cop-mach');
      const pre = document.getElementById('c5-cop-pre');
      try {
        const res = await req(`/api/v1/copilot/reports${mId ? '?machine_id=' + encodeURIComponent(mId) : ''}`);
        if (pre) pre.textContent = JSON.stringify(res, null, 2);
      } catch (err) { if (pre) pre.textContent = err.message; }
    },

    async runDiagnose() {
      const mId = syncSelector('c5-cop-mach');
      const prompt = document.getElementById('c5-cop-prompt')?.value.trim();
      if (!mId) return toast('Select a target machine', 'warning');
      document.getElementById('c5-cop-pre').textContent = `Running read-only diagnostics on ${mId}...`;
      try {
        const res = await req('/api/v1/copilot/diagnose', { method: 'POST', body: JSON.stringify({ machine_id: mId, prompt }) });
        document.getElementById('c5-cop-pre').textContent = JSON.stringify(res.report, null, 2);
        toast('AI Copilot diagnostic report generated', 'success');
      } catch (err) { toast(err.message, 'error'); }
    },

    async mountWall() {
      const root = document.getElementById('wall-view-root');
      if (!root) return;
      if (!root.dataset.init) {
        root.dataset.init = '1';
        root.innerHTML = cardWrap('🖥️ Multi-PC Fleet Wall', '4 / 9 / 16 Live Grid', null, 'window.Cyber5in1Views.mountWall()', `
          <div id="c5-wall-grid" style="display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:0.85rem;"></div>
        `);
      }
      const grid = document.getElementById('c5-wall-grid');
      if (!grid) return;
      try {
        const res = await req('/api/v1/fleet/wall?limit=16');
        const tiles = res.tiles || [];
        grid.innerHTML = tiles.length ? tiles.map(t => `
          <div class="card" style="padding:0.85rem; border:1px solid ${t.status === 'online' ? 'rgba(34,197,94,0.35)' : 'var(--border-subtle)'};">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:0.86rem;">${esc(t.hostname)}</strong>
              <span class="badge ${t.status === 'online' ? 'badge-success' : 'badge-subtle'}" style="font-size:0.68rem;">${esc(t.status)}</span>
            </div>
            <div style="font-size:0.74rem; color:var(--text-muted); margin:0.35rem 0;">${esc(t.os)} · CPU ${esc(t.cpu_pct)}% · RAM ${esc(t.ram_pct)}%</div>
            <div style="display:flex; gap:0.35rem; margin-top:0.5rem;">
              <button class="btn btn-primary" style="font-size:0.7rem;" onclick="window.appState.selectedMachineId='${esc(t.id)}'; navigate('desktop')">Desktop</button>
              <button class="btn btn-secondary" style="font-size:0.7rem;" onclick="window.appState.selectedMachineId='${esc(t.id)}'; navigate('terminal')">Terminal</button>
              <button class="btn btn-secondary" style="font-size:0.7rem;" onclick="window.appState.selectedMachineId='${esc(t.id)}'; navigate('connectivity')">Connect</button>
            </div>
          </div>
        `).join('') : '<div style="color:var(--text-muted);">No enrolled machines to display on wall.</div>';
      } catch (err) { grid.innerHTML = `<div style="color:#f87171;">${esc(err.message)}</div>`; }
    }
  };
})();
