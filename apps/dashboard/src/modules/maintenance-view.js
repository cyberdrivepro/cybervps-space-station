/**
 * CyberVPS Space Station - Admin Maintenance Mode View (v1.0)
 * Honest, CyberVPS-branded Administrator Maintenance Console for Shared RDP Hosts.
 * Provides session targeting, duration/scheduling, optional ACL file protection,
 * live notice screen preview, emergency activation, manual recovery, background
 * telemetry/ops shortcuts, and audit trail inspection.
 */
(function () {
  const mState = {
    mounted: false,
    machineId: '',
    stateData: null,
    sessions: [],
    selectedSessionIds: new Set(),
    countdownTimer: null,
    pollTimer: null
  };

  function apiBase() {
    return (window.cvpsApi && typeof window.cvpsApi.getBaseUrl === 'function')
      ? (window.cvpsApi.getBaseUrl() || '')
      : '';
  }

  function apiHeaders(extra = {}) {
    const base = (window.cvpsApi && typeof window.cvpsApi.getHeaders === 'function')
      ? window.cvpsApi.getHeaders()
      : { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    return { ...base, ...extra };
  }

  function toast(msg, type = 'info') {
    if (typeof window.showToast === 'function') window.showToast(msg, type);
    else console.log(`[Maintenance:${type}]`, msg);
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  async function mFetch(subPath, opts = {}) {
    const url = `${apiBase()}/api/v1/maintenance${subPath}`;
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: apiHeaders(opts.headers || {}),
      body: opts.body
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text || '{}'); } catch (_) { json = { raw: text }; }
    if (!res.ok) throw new Error(json.error || json.message || `HTTP ${res.status}`);
    return json;
  }

  function currentMachine() {
    const sel = document.getElementById('mnt-machine-select');
    const fromState = (window.appState && window.appState.machines && window.appState.machines[0]) ? window.appState.machines[0].id : '';
    return (sel && sel.value) || mState.machineId || fromState || '';
  }

  function syncMachineDropdown() {
    const sel = document.getElementById('mnt-machine-select');
    if (!sel) return;
    const machines = (window.appState && Array.isArray(window.appState.machines)) ? window.appState.machines : [];
    const prev = sel.value || mState.machineId;
    if (machines.length === 0) return;
    sel.innerHTML = machines.map((m) => (
      `<option value="${esc(m.id)}">${esc(m.hostname || m.id)} (${esc(m.os || 'Host')} · ${esc(m.status || 'unknown')})</option>`
    )).join('');
    if (prev && machines.some(m => m.id === prev)) sel.value = prev;
    else sel.value = machines[0].id;
    mState.machineId = sel.value;
  }

  function formatRemaining(ms) {
    if (!ms || ms <= 0) return '00:00';
    const sec = Math.floor(ms / 1000);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function startTimers() {
    if (mState.countdownTimer) clearInterval(mState.countdownTimer);
    mState.countdownTimer = setInterval(() => {
      const s = mState.stateData;
      const cd = document.getElementById('mnt-card-countdown');
      const pCd = document.getElementById('mnt-preview-countdown');
      if (!s || !s.active) {
        if (cd) cd.innerText = 'Inactive';
        if (pCd) pCd.innerText = 'Standby';
        return;
      }
      if (!s.expires_at) {
        if (cd) cd.innerText = 'Manual';
        if (pCd) pCd.innerText = 'Manual';
        return;
      }
      const txt = formatRemaining(Date.parse(s.expires_at) - Date.now());
      if (cd) cd.innerText = txt;
      if (pCd) pCd.innerText = txt;
    }, 1000);
  }

  function renderLayout() {
    const root = document.getElementById('maintenance-view-root');
    if (!root || root.dataset.initialized === '1') return;
    root.dataset.initialized = '1';

    root.innerHTML = `
      <!-- Top Control Header -->
      <div class="card" style="margin-bottom:1.25rem; border:1px solid rgba(56,189,248,0.35); background:var(--bg-surface);">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; background:linear-gradient(135deg, rgba(13,71,161,0.18), rgba(6,182,212,0.08));">
          <div>
            <div class="card-title" style="font-size:1.1rem;">
              <span>🛡️ Admin Maintenance Mode</span>
              <span id="mnt-status-badge" class="badge badge-secondary">Idle</span>
            </div>
            <div class="card-desc">
              Honest CyberVPS administrator maintenance notice, session targeting, temporary read-only file protection, and background administration.
            </div>
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center;">
            <select id="mnt-machine-select" class="form-control" style="min-width:220px; font-size:0.82rem;" onchange="window.MaintenanceView.onMachineSelect()">
              <option value="">Select Target Host...</option>
            </select>
            <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.refresh()">↻ Sync</button>
            <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.recoverHost()" style="border-color:rgba(245,158,11,0.5); color:#f59e0b;" title="Force clean recovery and restore permissions">🔧 Manual Recovery</button>
            <button type="button" class="btn btn-primary" onclick="window.MaintenanceView.emergencyActivate()" style="background:linear-gradient(135deg,#dc2626,#b91c1c); border-color:#ef4444;">🚨 Emergency Maintenance</button>
          </div>
        </div>
      </div>

      <!-- Status Summary Cards -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:0.85rem; margin-bottom:1.25rem;">
        <div class="card" style="padding:1rem;">
          <div style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">Maintenance Timer</div>
          <div id="mnt-card-countdown" style="font-size:1.65rem; font-weight:700; color:var(--accent-cyan); margin-top:0.25rem; font-variant-numeric:tabular-nums;">Inactive</div>
          <div id="mnt-card-eta" style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">ETA: --</div>
        </div>
        <div class="card" style="padding:1rem;">
          <div style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">Progress Status</div>
          <div id="mnt-card-pct" style="font-size:1.65rem; font-weight:700; margin-top:0.25rem;">0%</div>
          <div style="height:8px; background:rgba(255,255,255,0.08); border-radius:999px; overflow:hidden; margin-top:0.4rem;">
            <div id="mnt-card-bar" style="height:100%; width:0%; background:linear-gradient(90deg,#0284c7,#38bdf8); transition:width 0.3s;"></div>
          </div>
        </div>
        <div class="card" style="padding:1rem;">
          <div style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">File Protection (ACL)</div>
          <div id="mnt-card-acl" style="font-size:1.25rem; font-weight:700; margin-top:0.35rem;">Inactive</div>
          <div id="mnt-card-acl-detail" style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">No paths locked</div>
        </div>
        <div class="card" style="padding:1rem;">
          <div style="font-size:0.74rem; color:var(--text-muted); text-transform:uppercase;">Host Telemetry (CPU / RAM / Disk)</div>
          <div id="mnt-card-telemetry" style="font-size:1.15rem; font-weight:700; margin-top:0.35rem;">-- / -- / --</div>
          <div style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">Background admin ready</div>
        </div>
      </div>

      <!-- Main Grid: Configuration & Session Control + Honest Notice Preview -->
      <div style="display:grid; grid-template-columns:minmax(330px, 1.1fr) minmax(320px, 1fr); gap:1.1rem; margin-bottom:1.25rem;">
        <!-- Configuration & Start/Stop Card -->
        <div class="card" style="padding:1.15rem;">
          <div style="font-weight:700; font-size:0.95rem; margin-bottom:0.85rem;">⚙️ Maintenance Configuration & Schedule</div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.65rem; margin-bottom:0.75rem;">
            <div>
              <label style="display:block; font-size:0.74rem; color:var(--text-muted); margin-bottom:0.25rem;">Duration Preset</label>
              <select id="mnt-duration-select" class="form-control" style="width:100%; font-size:0.82rem;">
                <option value="5">5 Minutes</option>
                <option value="10" selected>10 Minutes</option>
                <option value="30">30 Minutes</option>
                <option value="manual">Manual (Until Disabled)</option>
              </select>
            </div>
            <div>
              <label style="display:block; font-size:0.74rem; color:var(--text-muted); margin-bottom:0.25rem;">Session Targeting Scope</label>
              <select id="mnt-scope-select" class="form-control" style="width:100%; font-size:0.82rem;">
                <option value="selected">Selected RDP / Host Sessions</option>
                <option value="all_shared">All Active Shared Sessions</option>
              </select>
            </div>
          </div>

          <div style="margin-bottom:0.75rem;">
            <label style="display:block; font-size:0.74rem; color:var(--text-muted); margin-bottom:0.25rem;">Custom Maintenance Notice Message</label>
            <textarea id="mnt-notice-input" class="form-control" rows="2" style="width:100%; font-size:0.82rem;" placeholder="Scheduled administrator maintenance is in progress...">Scheduled administrator maintenance is in progress. Active sessions and user files are preserved.</textarea>
          </div>

          <div style="margin-bottom:0.75rem; padding:0.75rem; border:1px solid var(--border-subtle); border-radius:8px; background:rgba(15,23,42,0.45);">
            <label style="display:flex; align-items:center; gap:0.5rem; font-size:0.8rem; font-weight:600; cursor:pointer;">
              <input type="checkbox" id="mnt-acl-toggle" />
              <span>Enable Temporary Read-Only Protection on Selected Paths</span>
            </label>
            <textarea id="mnt-acl-paths" class="form-control" rows="2" style="width:100%; font-size:0.78rem; margin-top:0.5rem;" placeholder="One path per line, e.g. C:\SharedConfigs\app.ini (Global OS roots blocked; original permissions restored automatically)"></textarea>
          </div>

          <div style="margin-bottom:0.85rem; display:flex; gap:0.65rem; flex-wrap:wrap; align-items:center;">
            <label style="display:flex; align-items:center; gap:0.4rem; font-size:0.78rem; cursor:pointer;">
              <input type="checkbox" id="mnt-launch-notice" checked />
              <span>Open CyberVPS Maintenance Notice on Target Session</span>
            </label>
          </div>

          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.95rem;">
            <button type="button" class="btn btn-primary" onclick="window.MaintenanceView.activate()">▶ Enable Maintenance Mode</button>
            <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.deactivate()" style="border-color:rgba(16,185,129,0.5); color:#10b981;">⏹ Disable & Restore</button>
            <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.extendMinutes(5)">+5m Extend</button>
          </div>

          <!-- Progress Update & Schedule -->
          <div style="border-top:1px solid var(--border-subtle); padding-top:0.85rem; display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div>
              <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Live Progress (<span id="mnt-slider-val">25</span>%)</label>
              <div style="display:flex; gap:0.4rem; align-items:center;">
                <input id="mnt-progress-slider" type="range" min="0" max="100" value="25" oninput="document.getElementById('mnt-slider-val').innerText=this.value" style="flex:1;" />
                <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.updateProgress()" style="font-size:0.74rem;">Update</button>
              </div>
            </div>
            <div>
              <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Schedule Start Time</label>
              <div style="display:flex; gap:0.4rem;">
                <input id="mnt-schedule-time" class="form-control" type="datetime-local" style="flex:1; font-size:0.76rem;" />
                <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.schedule()" style="font-size:0.74rem;">Schedule</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Honest CyberVPS Blue Maintenance Screen Live Preview -->
        <div class="card" style="padding:1.15rem; display:flex; flex-direction:column; justify-content:space-between;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.75rem;">
            <div style="font-weight:700; font-size:0.95rem;">🖥️ Honest CyberVPS Maintenance Screen</div>
            <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.openPublicNotice()" style="font-size:0.75rem;">↗ Open Full Screen Notice</button>
          </div>
          <div style="flex:1; min-height:270px; border-radius:12px; padding:1.5rem; background:radial-gradient(circle at 20% 20%, #0d47a1 0%, #082f68 48%, #041630 100%); border:1px solid rgba(56,189,248,0.4); color:#f8fafc; display:flex; flex-direction:column; justify-content:center; align-items:center; text-align:center;">
            <div style="display:inline-block; padding:4px 12px; border-radius:999px; background:rgba(56,189,248,0.16); border:1px solid rgba(56,189,248,0.4); color:#7dd3fc; font-size:0.68rem; font-weight:700; letter-spacing:0.08em; margin-bottom:0.85rem;">
              CYBERVPS SPACE STATION · OFFICIAL MAINTENANCE NOTICE
            </div>
            <h3 style="margin:0 0 0.5rem 0; font-size:1.25rem; color:#fff;">System Under Administrator Maintenance</h3>
            <p id="mnt-preview-msg" style="font-size:0.82rem; color:#e2e8f0; max-width:90%; background:rgba(15,39,74,0.7); padding:0.65rem 0.9rem; border-radius:8px; margin-bottom:0.9rem;">
              Scheduled administrator maintenance is in progress. Active sessions and user files are preserved.
            </p>
            <div style="width:86%; height:9px; border-radius:999px; background:rgba(255,255,255,0.14); overflow:hidden; margin-bottom:0.45rem;">
              <div id="mnt-preview-bar" style="height:100%; width:0%; background:linear-gradient(90deg,#0284c7,#38bdf8);"></div>
            </div>
            <div style="font-size:0.78rem; color:#bae6fd;">
              Progress: <span id="mnt-preview-pct">0%</span> · Remaining: <strong id="mnt-preview-countdown">Standby</strong>
            </div>
          </div>
          <div style="margin-top:0.65rem; font-size:0.73rem; color:var(--text-muted);">
            Transparent CyberVPS-branded notice only (never imitates Windows Update; exposes zero admin credentials).
          </div>
        </div>
      </div>

      <!-- Session Management & Background Administration -->
      <div style="display:grid; grid-template-columns:minmax(320px, 1fr) minmax(320px, 1fr); gap:1.1rem; margin-bottom:1.25rem;">
        <!-- Active RDP Sessions Table -->
        <div class="card" style="padding:1.1rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
            <div style="font-weight:700; font-size:0.92rem;">👥 Active RDP & Host Sessions</div>
            <div style="display:flex; gap:0.4rem;">
              <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.loadSessions()" style="font-size:0.74rem;">↻ Detect Sessions</button>
              <button type="button" class="btn btn-secondary" onclick="window.MaintenanceView.selectAllShared()" style="font-size:0.74rem;">☑ Select All Shared</button>
            </div>
          </div>
          <div class="table-responsive">
            <table style="width:100%; font-size:0.79rem;">
              <thead>
                <tr>
                  <th style="width:32px;">Use</th>
                  <th>Session ID</th>
                  <th>User</th>
                  <th>Session / State</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="mnt-sessions-tbody">
                <tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:1rem;">Click Detect Sessions to list live host sessions.</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Background Administration & Audit Log -->
        <div class="card" style="padding:1.1rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
            <div style="font-weight:700; font-size:0.92rem;">🧰 Background Admin Console & Audit Trail</div>
            <button type="button" class="btn btn-primary" onclick="window.MaintenanceView.verifyAdminBypass()" style="font-size:0.74rem;">🔐 Log Admin Bypass Session</button>
          </div>
          <div style="display:flex; gap:0.45rem; flex-wrap:wrap; margin-bottom:0.85rem;">
            <button type="button" class="btn btn-secondary" onclick="navigate('terminal')" style="font-size:0.75rem;">⌨️ ConPTY Terminal</button>
            <button type="button" class="btn btn-secondary" onclick="navigate('files')" style="font-size:0.75rem;">📁 File Manager</button>
            <button type="button" class="btn btn-secondary" onclick="navigate('services')" style="font-size:0.75rem;">⚙️ Services & Processes</button>
            <button type="button" class="btn btn-secondary" onclick="navigate('apps')" style="font-size:0.75rem;">📦 App Deployments</button>
          </div>
          <div style="font-size:0.76rem; font-weight:600; color:var(--text-muted); margin-bottom:0.4rem;">Recent Maintenance & Bypass Activity Log</div>
          <div id="mnt-activity-log" style="max-height:210px; overflow-y:auto; display:flex; flex-direction:column; gap:0.35rem;">
            <div style="font-size:0.76rem; color:var(--text-muted);">No maintenance events recorded yet.</div>
          </div>
        </div>
      </div>
    `;
  }

  window.MaintenanceView = {
    async mount() {
      renderLayout();
      syncMachineDropdown();
      mState.mounted = true;
      startTimers();
      await this.refresh();
      if (!mState.pollTimer) {
        mState.pollTimer = setInterval(() => {
          const panel = document.getElementById('view-maintenance');
          if (panel && panel.style.display !== 'none') this.refresh(true);
        }, 5000);
      }
    },

    onMachineSelect() {
      mState.selectedSessionIds.clear();
      this.refresh();
    },

    async refresh(silent = false) {
      renderLayout();
      syncMachineDropdown();
      const mId = currentMachine();
      if (!mId) return;
      mState.machineId = mId;

      try {
        const res = await mFetch(`/${encodeURIComponent(mId)}/status`);
        const st = res.state || {};
        mState.stateData = st;

        const badge = document.getElementById('mnt-status-badge');
        if (badge) {
          badge.className = st.active ? (st.emergency ? 'badge badge-danger' : 'badge badge-cyan') : (st.status === 'scheduled' ? 'badge badge-warning' : 'badge badge-secondary');
          badge.innerText = st.active ? (st.emergency ? 'EMERGENCY ACTIVE' : 'ACTIVE') : (st.status || 'idle').toUpperCase();
        }
        const pct = Number(st.progress_pct || 0);
        const pctEl = document.getElementById('mnt-card-pct');
        const barEl = document.getElementById('mnt-card-bar');
        const etaEl = document.getElementById('mnt-card-eta');
        if (pctEl) pctEl.innerText = `${pct}%`;
        if (barEl) barEl.style.width = `${pct}%`;
        if (etaEl) etaEl.innerText = st.expires_at ? `ETA: ${new Date(st.expires_at).toLocaleTimeString()}` : (st.active ? 'Manual Mode' : 'Not active');

        const pMsg = document.getElementById('mnt-preview-msg');
        const pBar = document.getElementById('mnt-preview-bar');
        const pPct = document.getElementById('mnt-preview-pct');
        if (pMsg) pMsg.innerText = st.notice_message || '';
        if (pBar) pBar.style.width = `${pct}%`;
        if (pPct) pPct.innerText = `${pct}%`;

        const fp = st.file_protection || {};
        const aclEl = document.getElementById('mnt-card-acl');
        const aclDet = document.getElementById('mnt-card-acl-detail');
        if (aclEl) aclEl.innerText = String(fp.status || 'inactive').toUpperCase();
        if (aclDet) aclDet.innerText = fp.enabled ? `${(fp.paths || []).length} configured path(s)` : 'No paths locked';

        const mach = (window.appState && window.appState.machines) ? window.appState.machines.find(x => x.id === mId) : null;
        const tel = (mach && mach.telemetry) || {};
        const telEl = document.getElementById('mnt-card-telemetry');
        if (telEl) {
          telEl.innerText = `${tel.cpu ?? '--'}% / ${tel.ram ?? '--'}% / ${tel.disk ?? '--'}%`;
        }

        const logBox = document.getElementById('mnt-activity-log');
        const logs = st.activity_log || [];
        if (logBox) {
          logBox.innerHTML = logs.length ? logs.slice(0, 20).map((e) => (
            `<div style="padding:0.4rem 0.6rem; border:1px solid var(--border-subtle); border-radius:6px; font-size:0.74rem; background:rgba(2,6,23,0.45);">
              <div><strong>${esc(e.action)}</strong> · <span style="color:var(--accent-cyan);">${esc(e.actor)}</span></div>
              <div style="color:var(--text-muted);">${esc(e.detail)} · ${esc(e.timestamp)}</div>
            </div>`
          )).join('') : '<div style="font-size:0.76rem; color:var(--text-muted);">No maintenance events recorded yet.</div>';
        }
      } catch (err) {
        if (!silent) toast(`Maintenance status: ${err.message}`, 'warning');
      }
      if (!silent) await this.loadSessions();
    },

    async loadSessions() {
      const mId = currentMachine();
      const tbody = document.getElementById('mnt-sessions-tbody');
      if (!mId || !tbody) return;
      try {
        const res = await mFetch(`/${encodeURIComponent(mId)}/sessions`);
        mState.sessions = res.sessions || [];
        if (!mState.sessions.length) {
          tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:1rem;">No active interactive sessions detected.</td></tr>';
          return;
        }
        tbody.innerHTML = mState.sessions.map((s) => {
          const checked = mState.selectedSessionIds.has(String(s.id)) ? 'checked' : '';
          return `
            <tr>
              <td><input type="checkbox" ${checked} onchange="window.MaintenanceView.toggleSession('${esc(s.id)}', this.checked)" /></td>
              <td><code>${esc(s.id)}</code></td>
              <td>${esc(s.user || 'User')}</td>
              <td>${esc(s.session_name || 'Console')} · <span class="badge badge-subtle">${esc(s.state || 'Active')}</span></td>
              <td>
                <button type="button" class="btn btn-secondary" style="font-size:0.7rem; padding:0.2rem 0.5rem; color:#f87171; border-color:rgba(248,113,113,0.4);" onclick="window.MaintenanceView.terminateSession('${esc(s.id)}', '${esc(s.user || 'User')}')">Terminate</button>
              </td>
            </tr>
          `;
        }).join('');
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:1rem;">${esc(err.message)}</td></tr>`;
      }
    },

    toggleSession(id, isChecked) {
      if (isChecked) mState.selectedSessionIds.add(String(id));
      else mState.selectedSessionIds.delete(String(id));
    },

    selectAllShared() {
      mState.sessions.forEach((s) => {
        if (String(s.id) !== '0') mState.selectedSessionIds.add(String(s.id));
      });
      const scopeEl = document.getElementById('mnt-scope-select');
      if (scopeEl) scopeEl.value = 'all_shared';
      this.loadSessions();
      toast('Selected all active shared sessions', 'info');
    },

    _buildConfigPayload(isEmergency = false) {
      const durRaw = document.getElementById('mnt-duration-select')?.value || '10';
      const duration_minutes = durRaw === 'manual' ? null : parseInt(durRaw, 10);
      const target_scope = isEmergency ? 'all_shared' : (document.getElementById('mnt-scope-select')?.value || 'selected');
      const notice_message = document.getElementById('mnt-notice-input')?.value.trim() || '';
      const progress_pct = parseInt(document.getElementById('mnt-progress-slider')?.value || '15', 10);
      const protEnabled = Boolean(document.getElementById('mnt-acl-toggle')?.checked);
      const rawPaths = (document.getElementById('mnt-acl-paths')?.value || '').split(/\r?\n|,/).map(x => x.trim()).filter(Boolean);
      const target_sessions = mState.sessions.filter(s => mState.selectedSessionIds.has(String(s.id)));
      const launch_local_notice = Boolean(document.getElementById('mnt-launch-notice')?.checked);

      return {
        emergency: isEmergency,
        duration_minutes,
        target_scope,
        target_sessions,
        notice_message,
        progress_pct,
        launch_local_notice,
        file_protection: { enabled: protEnabled, paths: rawPaths }
      };
    },

    async activate() {
      const mId = currentMachine();
      if (!mId) return toast('Select a target machine first', 'warning');
      const payload = this._buildConfigPayload(false);
      if (payload.target_scope === 'selected' && payload.target_sessions.length === 0 && mState.sessions.length > 0) {
        if (!confirm('No specific session is selected. Proceed applying maintenance state to host without targeting a single session?')) return;
      }
      try {
        await mFetch(`/${encodeURIComponent(mId)}/activate`, { method: 'POST', body: JSON.stringify(payload) });
        toast('Admin Maintenance Mode enabled', 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async emergencyActivate() {
      const mId = currentMachine();
      if (!mId) return toast('Select a target machine first', 'warning');
      if (!confirm(`Activate EMERGENCY Maintenance Mode across shared sessions on '${mId}'?`)) return;
      try {
        await mFetch(`/${encodeURIComponent(mId)}/activate`, { method: 'POST', body: JSON.stringify(this._buildConfigPayload(true)) });
        toast('Emergency Maintenance Mode active', 'warning');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async schedule() {
      const mId = currentMachine();
      const val = document.getElementById('mnt-schedule-time')?.value;
      if (!mId || !val) return toast('Pick a schedule start date/time first', 'warning');
      const iso = new Date(val).toISOString();
      try {
        const cfg = this._buildConfigPayload(false);
        await mFetch(`/${encodeURIComponent(mId)}/schedule`, {
          method: 'POST',
          body: JSON.stringify({ ...cfg, scheduled_start_at: iso })
        });
        toast(`Maintenance scheduled for ${new Date(val).toLocaleString()}`, 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async updateProgress() {
      const mId = currentMachine();
      const progress_pct = parseInt(document.getElementById('mnt-progress-slider')?.value || '50', 10);
      const notice_message = document.getElementById('mnt-notice-input')?.value.trim();
      try {
        await mFetch(`/${encodeURIComponent(mId)}/update`, {
          method: 'POST',
          body: JSON.stringify({ progress_pct, notice_message })
        });
        toast(`Updated progress to ${progress_pct}%`, 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async extendMinutes(mins) {
      const mId = currentMachine();
      try {
        await mFetch(`/${encodeURIComponent(mId)}/update`, {
          method: 'POST',
          body: JSON.stringify({ extend_minutes: mins })
        });
        toast(`Extended maintenance by +${mins} minutes`, 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async deactivate() {
      const mId = currentMachine();
      if (!confirm(`Disable Maintenance Mode on '${mId}' and restore protected file permissions?`)) return;
      try {
        await mFetch(`/${encodeURIComponent(mId)}/deactivate`, { method: 'POST', body: '{}' });
        toast('Maintenance Mode disabled & permissions restored', 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async recoverHost() {
      const mId = currentMachine();
      if (!confirm(`Run Manual Recovery on '${mId}' to force-clear maintenance state and restore file permissions?`)) return;
      try {
        await mFetch(`/${encodeURIComponent(mId)}/recover`, { method: 'POST', body: JSON.stringify({ reason: 'dashboard_manual_recovery' }) });
        toast('Manual maintenance recovery completed', 'success');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async terminateSession(sessionId, user) {
      const mId = currentMachine();
      if (!confirm(`WARNING: Explicitly log off / terminate session #${sessionId} (${user}) on '${mId}'? Unsaved work in that session may be lost.`)) return;
      try {
        await mFetch(`/${encodeURIComponent(mId)}/sessions/terminate`, {
          method: 'POST',
          body: JSON.stringify({ session_id: sessionId, confirm: true, reason: 'Admin explicit termination during maintenance' })
        });
        toast(`Session #${sessionId} terminated`, 'warning');
        await this.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async verifyAdminBypass() {
      const mId = currentMachine();
      try {
        await mFetch(`/${encodeURIComponent(mId)}/bypass`, {
          method: 'POST',
          body: JSON.stringify({ action: 'dashboard_background_admin', detail: 'Verified administrator session accessing background maintenance tools' })
        });
        toast('Administrator maintenance bypass verified & audit logged', 'success');
        await this.refresh(true);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    openPublicNotice() {
      const mId = currentMachine();
      if (!mId) return toast('Select a target machine first', 'warning');
      window.open(`${apiBase()}/maintenance?machine_id=${encodeURIComponent(mId)}`, '_blank', 'noopener');
    }
  };
})();
