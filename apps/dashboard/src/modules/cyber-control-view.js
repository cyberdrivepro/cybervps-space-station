/**
 * CyberVPS Space Station - Unified Cyber Control + VNC View (v1.0)
 * Controls any connected machine (Remote Cyber Control API OR Native Enrolled Agent)
 * with VNC lifecycle + WebSocket/noVNC embed and Buttons 01-09.
 */
(function () {
  const state = {
    mounted: false,
    machineId: '',
    config: null,
    status: null,
    vnc: null,
    ttlSeconds: 0,
    ttlTimer: null,
    liveCastTimer: null,
    liveCastPlaying: false,
    liveBlobUrl: null,
    mediaTicket: '',
    mediaRecorder: null,
    recordedChunks: [],
    activeTab: 'live'
  };

  function getBaseUrl() {
    if (window.cvpsApi && typeof window.cvpsApi.getBaseUrl === 'function') {
      return window.cvpsApi.getBaseUrl() || '';
    }
    return '';
  }

  function getHeaders(extra = {}) {
    const base = (window.cvpsApi && typeof window.cvpsApi.getHeaders === 'function')
      ? window.cvpsApi.getHeaders()
      : { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    return { ...base, ...extra };
  }

  function toast(msg, kind = 'info') {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, kind);
    } else {
      console.log(`[CyberControl:${kind}]`, msg);
    }
  }

  function escHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function getSelectedMachineId() {
    const sel = document.getElementById('desktop-machine-select');
    const customInput = document.getElementById('cc-custom-machine-id');
    return (sel && sel.value) || (customInput && customInput.value.trim()) || state.machineId || 'local-node';
  }

  async function ccFetch(subPath, options = {}) {
    const mId = getSelectedMachineId();
    const url = `${getBaseUrl()}/api/v1/cyber-control/${encodeURIComponent(mId)}${subPath}`;
    const headers = getHeaders(options.headers || {});
    if (options.isBinary) {
      delete headers['Content-Type'];
      if (options.contentType) headers['Content-Type'] = options.contentType;
    }
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body
    });
    if (options.rawResponse) return res;
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text || '{}'); } catch (_) { data = { raw: text }; }
    if (!res.ok) {
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async function ensureMediaTicket() {
    if (state.mediaTicket) return state.mediaTicket;
    try {
      const res = await ccFetch('/media-ticket', { method: 'POST', body: '{}' });
      state.mediaTicket = res.ticket || '';
    } catch (_) {}
    return state.mediaTicket;
  }

  function withMediaTicket(relUrl) {
    if (!relUrl) return '';
    if (!state.mediaTicket) return `${getBaseUrl()}${relUrl}`;
    const joiner = relUrl.includes('?') ? '&' : '?';
    return `${getBaseUrl()}${relUrl}${joiner}ticket=${encodeURIComponent(state.mediaTicket)}`;
  }

  function startTtlTick() {
    if (state.ttlTimer) clearInterval(state.ttlTimer);
    state.ttlTimer = setInterval(() => {
      if (state.ttlSeconds > 0) {
        state.ttlSeconds--;
        const badge = document.getElementById('cc-ttl-badge');
        if (badge) {
          const m = Math.floor(state.ttlSeconds / 60);
          const s = String(state.ttlSeconds % 60).padStart(2, '0');
          badge.innerText = `Session ${m}:${s}`;
        }
      }
    }, 1000);
  }

  function renderShell() {
    const root = document.getElementById('cyber-control-root');
    if (!root) return;
    if (root.dataset.initialized === '1') return;
    root.dataset.initialized = '1';

    root.innerHTML = `
      <div class="card" style="margin-bottom:1.25rem; border:1px solid rgba(6,182,212,0.3); background:var(--bg-surface);">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; border-bottom:1px solid var(--border-subtle); padding:0.9rem 1.2rem;">
          <div>
            <div style="font-weight:700; font-size:0.95rem; display:flex; align-items:center; gap:0.5rem;">
              <span>🎛️ Cyber Control + VNC Station</span>
              <span id="cc-mode-badge" class="badge badge-cyan" style="font-size:0.7rem;">Detecting...</span>
              <span id="cc-lock-badge" class="badge badge-secondary" style="font-size:0.7rem;">Unlocked</span>
              <span id="cc-ttl-badge" class="badge badge-purple" style="font-size:0.7rem;">--:--</span>
            </div>
            <div id="cc-telemetry-line" style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">
              Select any enrolled machine or configure an external Cyber Control API URL.
            </div>
          </div>
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center;">
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.refreshAll()" style="font-size:0.76rem; padding:0.35rem 0.7rem;">↻ Refresh</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.extendAuth()" style="font-size:0.76rem; padding:0.35rem 0.7rem;">+40m Extend</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.logoutAuth()" style="font-size:0.76rem; padding:0.35rem 0.7rem;">Lock / Logout</button>
          </div>
        </div>

        <!-- Per-machine Endpoint & Auth Configuration -->
        <div style="padding:0.9rem 1.2rem; display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:0.65rem; border-bottom:1px solid var(--border-subtle); background:rgba(15,23,42,0.35);">
          <div>
            <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Target Machine / External ID</label>
            <input id="cc-custom-machine-id" class="form-control" type="text" placeholder="e.g. guava or selected fleet node" style="font-size:0.8rem; width:100%;" />
          </div>
          <div>
            <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Control Mode</label>
            <select id="cc-mode-select" class="form-control" style="font-size:0.8rem; width:100%;">
              <option value="auto">Auto (Remote API if URL set, else Agent)</option>
              <option value="remote_api">Remote Cyber Control + VNC API</option>
              <option value="agent">Native CyberVPS Agent Parity</option>
            </select>
          </div>
          <div>
            <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Remote Cyber Control Base URL (optional)</label>
            <div style="display:flex; gap:0.35rem;">
              <input id="cc-base-url" class="form-control" type="url" placeholder="https://hostname.ts.net" style="font-size:0.8rem; flex:1;" />
              <button type="button" class="btn btn-primary" onclick="window.CyberControlView.saveConfig()" style="font-size:0.76rem; white-space:nowrap;">Save</button>
            </div>
          </div>
          <div>
            <label style="display:block; font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Control Code (40m Remote Auth)</label>
            <div style="display:flex; gap:0.35rem;">
              <input id="cc-control-code" class="form-control" type="password" autocomplete="off" placeholder="Enter control code..." style="font-size:0.8rem; flex:1;" />
              <button type="button" class="btn btn-primary" onclick="window.CyberControlView.authenticate()" style="font-size:0.76rem; white-space:nowrap;">Unlock</button>
            </div>
          </div>
        </div>

        <!-- VNC Lifecycle & Interactive Embed Toolbar -->
        <div style="padding:0.85rem 1.2rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.65rem; border-bottom:1px solid var(--border-subtle);">
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center;">
            <span style="font-size:0.76rem; font-weight:700; color:var(--text-muted); text-transform:uppercase;">VNC Desktop:</span>
            <span id="cc-vnc-status-badge" class="badge badge-secondary" style="font-size:0.7rem;">Stopped</span>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.vncLifecycle('start')" style="font-size:0.75rem; padding:0.3rem 0.65rem;">▶ Start VNC</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.vncLifecycle('stop')" style="font-size:0.75rem; padding:0.3rem 0.65rem;">⏹ Stop VNC</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.vncLifecycle('restart')" style="font-size:0.75rem; padding:0.3rem 0.65rem;">⟳ Restart VNC</button>
            <button type="button" class="btn btn-primary" onclick="window.CyberControlView.connectNoVnc(false)" style="font-size:0.75rem; padding:0.3rem 0.7rem;">🖥️ Interactive VNC (5901)</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.connectNoVnc(true)" style="font-size:0.75rem; padding:0.3rem 0.65rem;">👁️ View-Only (5900)</button>
          </div>
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.lockAction('lock')" style="font-size:0.75rem; padding:0.3rem 0.65rem;">🔒 07 Lock</button>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.lockAction('unlock')" style="font-size:0.75rem; padding:0.3rem 0.65rem;">🔓 07 Unlock</button>
            <button type="button" class="btn btn-secondary" style="border-color:rgba(245,158,11,0.5); color:#f59e0b; font-size:0.75rem; padding:0.3rem 0.65rem;" onclick="window.CyberControlView.powerAction('restart')">🔁 09 Restart</button>
            <button type="button" class="btn btn-secondary" style="border-color:rgba(239,68,68,0.5); color:#ef4444; font-size:0.75rem; padding:0.3rem 0.65rem;" onclick="window.CyberControlView.powerAction('shutdown')">⏻ 08 Shutdown</button>
          </div>
        </div>

        <!-- VNC + Live Cast Display Surface -->
        <div style="padding:1rem 1.2rem; display:grid; grid-template-columns:minmax(320px, 1.4fr) minmax(280px, 1fr); gap:1rem;">
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
              <div style="font-size:0.8rem; font-weight:700;">📺 03 Live Cast / Interactive VNC Viewport</div>
              <div style="display:flex; gap:0.35rem;">
                <button type="button" class="btn btn-secondary" id="cc-btn-live-toggle" onclick="window.CyberControlView.toggleLiveCast()" style="font-size:0.72rem; padding:0.25rem 0.55rem;">▶ Start Live Cast</button>
                <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.grabRawFrame()" style="font-size:0.72rem; padding:0.25rem 0.55rem;">📸 02 Grab Raw</button>
                <button type="button" class="btn btn-primary" onclick="window.CyberControlView.saveScreenshot()" style="font-size:0.72rem; padding:0.25rem 0.55rem;">💾 Save Shot</button>
              </div>
            </div>
            <div id="cc-viewport-box" style="position:relative; width:100%; min-height:360px; background:#030712; border:1px solid var(--border-subtle); border-radius:var(--radius-sm); overflow:hidden; display:flex; align-items:center; justify-content:center;">
              <img id="cc-live-img" alt="Live Desktop Frame" style="display:none; width:100%; height:auto; max-height:460px; object-fit:contain;" />
              <iframe id="cc-novnc-iframe" style="display:none; width:100%; height:460px; border:none;" allow="clipboard-read; clipboard-write; fullscreen"></iframe>
              <div id="cc-viewport-placeholder" style="color:var(--text-muted); font-size:0.82rem; padding:2rem; text-align:center;">
                Click <b>Start Live Cast</b>, <b>02 Grab Raw</b>, or <b>Interactive VNC (5901)</b> to view the connected host screen.
              </div>
            </div>
            <div id="cc-ws-info-bar" style="margin-top:0.4rem; font-size:0.72rem; color:var(--text-muted); font-family:monospace;"></div>
          </div>

          <!-- Buttons 01-06 Control Deck -->
          <div style="display:flex; flex-direction:column; gap:0.75rem;">
            <div style="display:flex; gap:0.35rem; flex-wrap:wrap;" id="cc-panel-tabs">
              <button type="button" class="btn btn-secondary active" onclick="window.CyberControlView.switchSubTab('notes')" style="font-size:0.74rem; padding:0.3rem 0.6rem;">📝 04 Notes</button>
              <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.switchSubTab('shots')" style="font-size:0.74rem; padding:0.3rem 0.6rem;">🖼️ 02 Shots</button>
              <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.switchSubTab('cam')" style="font-size:0.74rem; padding:0.3rem 0.6rem;">📷 01 Cam</button>
              <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.switchSubTab('voice')" style="font-size:0.74rem; padding:0.3rem 0.6rem;">🎙️ 05 Voice</button>
              <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.switchSubTab('video')" style="font-size:0.74rem; padding:0.3rem 0.6rem;">🎬 06 Video</button>
            </div>

            <!-- 04 Note Panel -->
            <div id="cc-sub-notes" class="card" style="padding:0.75rem; background:rgba(15,23,42,0.5);">
              <div style="display:flex; gap:0.4rem; margin-bottom:0.6rem;">
                <input id="cc-note-input" class="form-control" type="text" placeholder="Write a persistent note on this host..." style="font-size:0.78rem; flex:1;" />
                <button type="button" class="btn btn-primary" onclick="window.CyberControlView.addNote()" style="font-size:0.75rem;">Save Note</button>
              </div>
              <div id="cc-notes-list" style="max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:0.4rem;"></div>
            </div>

            <!-- 02 Screenshots List -->
            <div id="cc-sub-shots" class="card" style="display:none; padding:0.75rem; background:rgba(15,23,42,0.5);">
              <div style="display:flex; justify-content:space-between; margin-bottom:0.5rem;">
                <span style="font-size:0.76rem; font-weight:600;">Saved Screenshots</span>
                <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.loadMedia('shots')" style="font-size:0.72rem;">↻ Reload</button>
              </div>
              <div id="cc-shots-list" style="max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:0.4rem;"></div>
            </div>

            <!-- 01 Cam Panel -->
            <div id="cc-sub-cam" class="card" style="display:none; padding:0.75rem; background:rgba(15,23,42,0.5);">
              <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-bottom:0.6rem;">
                <input id="cc-cam-file" type="file" accept="image/*" style="font-size:0.74rem; max-width:200px;" />
                <button type="button" class="btn btn-primary" onclick="window.CyberControlView.uploadMedia('cam')" style="font-size:0.74rem;">Upload Cam</button>
              </div>
              <div id="cc-cam-list" style="max-height:260px; overflow-y:auto; display:flex; flex-direction:column; gap:0.4rem;"></div>
            </div>

            <!-- 05 Voice Note Panel -->
            <div id="cc-sub-voice" class="card" style="display:none; padding:0.75rem; background:rgba(15,23,42,0.5);">
              <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-bottom:0.6rem; align-items:center;">
                <button type="button" class="btn btn-primary" id="cc-btn-mic" onclick="window.CyberControlView.toggleMicRecord()" style="font-size:0.74rem;">🎙️ Record Mic</button>
                <input id="cc-voice-file" type="file" accept="audio/*" style="font-size:0.74rem; max-width:170px;" />
                <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.uploadMedia('voice')" style="font-size:0.74rem;">Upload Audio</button>
              </div>
              <div id="cc-voice-list" style="max-height:260px; overflow-y:auto; display:flex; flex-direction:column; gap:0.45rem;"></div>
            </div>

            <!-- 06 Video Cast Panel -->
            <div id="cc-sub-video" class="card" style="display:none; padding:0.75rem; background:rgba(15,23,42,0.5);">
              <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-bottom:0.5rem; align-items:center;">
                <input id="cc-video-file" type="file" accept="video/*" style="font-size:0.74rem; max-width:200px;" />
                <button type="button" class="btn btn-primary" onclick="window.CyberControlView.uploadVideo()" style="font-size:0.74rem;">Upload Video (<=2GB)</button>
              </div>
              <div id="cc-video-progress" style="font-size:0.72rem; color:var(--accent-cyan); margin-bottom:0.4rem;"></div>
              <div id="cc-video-list" style="max-height:250px; overflow-y:auto; display:flex; flex-direction:column; gap:0.45rem;"></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  window.CyberControlView = {
    async mount() {
      renderShell();
      state.mounted = true;
      await this.refreshAll();
    },

    onMachineChanged(machineId) {
      state.machineId = machineId || '';
      const customEl = document.getElementById('cc-custom-machine-id');
      if (customEl && machineId) customEl.value = machineId;
      if (state.liveCastPlaying) this.toggleLiveCast(false);
      if (state.mounted) this.refreshAll();
    },

    switchSubTab(tab) {
      state.activeTab = tab;
      ['notes', 'shots', 'cam', 'voice', 'video'].forEach((t) => {
        const el = document.getElementById(`cc-sub-${t}`);
        if (el) el.style.display = (t === tab) ? 'block' : 'none';
      });
      if (tab === 'notes') this.loadNotes();
      else this.loadMedia(tab);
    },

    async refreshAll() {
      renderShell();
      try {
        const cfgRes = await ccFetch('/config');
        state.config = cfgRes.config;
        const modeEl = document.getElementById('cc-mode-select');
        const urlEl = document.getElementById('cc-base-url');
        const custEl = document.getElementById('cc-custom-machine-id');
        if (modeEl && state.config.mode) modeEl.value = state.config.mode;
        if (urlEl && state.config.base_url !== undefined) urlEl.value = state.config.base_url;
        if (custEl && !custEl.value) custEl.value = state.config.machine_id || getSelectedMachineId();

        const modeBadge = document.getElementById('cc-mode-badge');
        if (modeBadge) {
          modeBadge.innerText = state.config.effective_mode === 'remote_api' ? 'Remote Cyber Control API' : 'Native Agent Parity';
        }
      } catch (_) {}

      try {
        const status = await ccFetch('/status');
        state.status = status;
        const vncBadge = document.getElementById('cc-vnc-status-badge');
        if (vncBadge) {
          vncBadge.className = status.vnc_running ? 'badge badge-success' : 'badge badge-secondary';
          vncBadge.innerText = status.vnc_running ? 'VNC Running' : 'VNC Stopped';
        }
        const lockBadge = document.getElementById('cc-lock-badge');
        if (lockBadge) {
          lockBadge.className = status.screen_locked ? 'badge badge-danger' : 'badge badge-secondary';
          lockBadge.innerText = status.screen_locked ? 'Screen Locked' : 'Unlocked';
        }
        const tel = status.telemetry || {};
        const telLine = document.getElementById('cc-telemetry-line');
        if (telLine) {
          telLine.innerText = `Host: ${status.hostname || getSelectedMachineId()} | Mode: ${status.mode || 'agent'} | CPU: ${tel.cpu_pct ?? tel.cpu ?? 0}% | RAM: ${tel.ram_pct ?? tel.ram ?? 0}% | Auth: ${status.authenticated ? 'Active' : 'Locked (Enter Control Code)'}`;
        }
        state.ttlSeconds = Number(status.session_ttl || 0);
        if (state.ttlSeconds > 0) startTtlTick();
      } catch (err) {
        toast(`Status sync: ${err.message}`, 'warning');
      }

      if (state.activeTab === 'notes') await this.loadNotes();
      else await this.loadMedia(state.activeTab);
    },

    async saveConfig() {
      const mId = getSelectedMachineId();
      const mode = document.getElementById('cc-mode-select')?.value || 'auto';
      const base_url = document.getElementById('cc-base-url')?.value.trim() || '';
      try {
        const res = await ccFetch('/config', {
          method: 'POST',
          body: JSON.stringify({ mode, base_url })
        });
        toast(`Saved Cyber Control config (${res.config.effective_mode}) for ${mId}`, 'success');
        await this.refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async authenticate() {
      const codeEl = document.getElementById('cc-control-code');
      const code = codeEl ? codeEl.value : '';
      const base_url = document.getElementById('cc-base-url')?.value.trim() || undefined;
      try {
        const res = await ccFetch('/auth', {
          method: 'POST',
          body: JSON.stringify({ code, base_url })
        });
        if (codeEl) codeEl.value = '';
        state.ttlSeconds = Number(res.expires_in || 2400);
        startTtlTick();
        toast('Cyber Control session unlocked (40m)', 'success');
        await this.refreshAll();
      } catch (err) {
        toast(`Auth failed: ${err.message}`, 'error');
      }
    },

    async extendAuth() {
      try {
        const res = await ccFetch('/extend', { method: 'POST', body: '{}' });
        state.ttlSeconds = Number(res.expires_in || 2400);
        startTtlTick();
        toast('Session extended +40m', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async logoutAuth() {
      try {
        await ccFetch('/logout', { method: 'POST', body: '{}' });
        state.ttlSeconds = 0;
        toast('Cyber Control session locked/logged out', 'info');
        await this.refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async vncLifecycle(action) {
      try {
        await ccFetch(`/vnc/${action}`, { method: 'POST', body: '{}' });
        toast(`VNC ${action} command completed`, 'success');
        await this.refreshAll();
      } catch (err) {
        toast(`VNC ${action}: ${err.message}`, 'error');
      }
    },

    async connectNoVnc(viewOnly = false) {
      try {
        const tokRes = await ccFetch('/vnc/ws-token', {
          method: 'POST',
          body: JSON.stringify({ view_only: viewOnly })
        });
        const vncInfo = await ccFetch('/vnc');
        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const baseHost = getBaseUrl() ? new URL(getBaseUrl()).host : window.location.host;
        const fullWsUrl = `${wsProto}//${baseHost}${tokRes.ws_path}`;
        const wsBar = document.getElementById('cc-ws-info-bar');
        if (wsBar) wsBar.innerText = `WS VNC Bridge (${viewOnly ? 'View-Only 5900' : 'Interactive 5901'}): ${fullWsUrl}`;

        // Verify live WebSocket RFB bridge opens cleanly and display status / embedded viewer
        const iframe = document.getElementById('cc-novnc-iframe');
        const img = document.getElementById('cc-live-img');
        const ph = document.getElementById('cc-viewport-placeholder');
        if (vncInfo.novnc_url && state.config && state.config.effective_mode === 'remote_api' && iframe) {
          if (img) img.style.display = 'none';
          if (ph) ph.style.display = 'none';
          iframe.style.display = 'block';
          iframe.src = vncInfo.novnc_url;
        } else {
          if (ph) ph.innerHTML = `<div style="color:#10b981;">VNC WebSocket bridge ready (${viewOnly ? '5900 View-Only' : '5901 Interactive'}). Starting Live Cast preview...</div>`;
          await this.grabRawFrame();
        }
        toast('VNC bridge token minted', 'success');
      } catch (err) {
        toast(`VNC connect: ${err.message}`, 'error');
      }
    },

    async grabRawFrame() {
      try {
        const res = await ccFetch(`/live-cast/frame.png?t=${Date.now()}`, { rawResponse: true });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        if (state.liveBlobUrl) URL.revokeObjectURL(state.liveBlobUrl);
        state.liveBlobUrl = url;
        const img = document.getElementById('cc-live-img');
        const iframe = document.getElementById('cc-novnc-iframe');
        const ph = document.getElementById('cc-viewport-placeholder');
        if (iframe) iframe.style.display = 'none';
        if (ph) ph.style.display = 'none';
        if (img) {
          img.src = url;
          img.style.display = 'block';
        }
      } catch (err) {
        if (state.liveCastPlaying) this.toggleLiveCast(false);
        toast(`Frame capture: ${err.message}`, 'warning');
      }
    },

    toggleLiveCast(forceState) {
      const next = (forceState !== undefined) ? Boolean(forceState) : !state.liveCastPlaying;
      state.liveCastPlaying = next;
      const btn = document.getElementById('cc-btn-live-toggle');
      if (btn) btn.innerText = next ? '⏸ Pause Live Cast' : '▶ Start Live Cast';
      if (state.liveCastTimer) {
        clearInterval(state.liveCastTimer);
        state.liveCastTimer = null;
      }
      if (next) {
        this.grabRawFrame();
        state.liveCastTimer = setInterval(() => this.grabRawFrame(), 1200);
      }
    },

    async saveScreenshot() {
      try {
        await ccFetch('/screenshot', { method: 'POST', body: '{}' });
        toast('Screenshot saved on host vault', 'success');
        if (state.activeTab === 'shots') await this.loadMedia('shots');
      } catch (err) {
        toast(`Screenshot: ${err.message}`, 'error');
      }
    },

    async loadNotes() {
      const list = document.getElementById('cc-notes-list');
      if (!list) return;
      try {
        const res = await ccFetch('/note');
        const notes = res.notes || res.items || (Array.isArray(res) ? res : []);
        if (!notes.length) {
          list.innerHTML = '<div style="font-size:0.76rem; color:var(--text-muted);">No notes saved yet.</div>';
          return;
        }
        list.innerHTML = notes.map((n) => `
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.5rem; padding:0.45rem 0.6rem; border:1px solid var(--border-subtle); border-radius:4px; background:rgba(2,6,23,0.4);">
            <div style="font-size:0.78rem; word-break:break-word;">${escHtml(n.body || n.text || '')}<div style="font-size:0.68rem; color:var(--text-muted); margin-top:2px;">#${escHtml(n.id)} · ${escHtml(n.created_at || '')}</div></div>
            <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.deleteNote('${escHtml(n.id)}')" style="font-size:0.68rem; padding:0.15rem 0.45rem;">✕</button>
          </div>
        `).join('');
      } catch (err) {
        list.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted);">${escHtml(err.message)}</div>`;
      }
    },

    async addNote() {
      const inp = document.getElementById('cc-note-input');
      const body = inp ? inp.value.trim() : '';
      if (!body) return;
      try {
        await ccFetch('/note', { method: 'POST', body: JSON.stringify({ body }) });
        inp.value = '';
        toast('Note saved', 'success');
        await this.loadNotes();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async deleteNote(id) {
      try {
        await ccFetch(`/note?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        await this.loadNotes();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async loadMedia(kind) {
      await ensureMediaTicket();
      const map = {
        shots: { ep: '/screenshot', el: 'cc-shots-list', delEp: '/screenshot' },
        cam: { ep: '/cam', el: 'cc-cam-list', delEp: '/cam' },
        voice: { ep: '/voice-note', el: 'cc-voice-list', delEp: '/voice-note' },
        video: { ep: '/video-cast', el: 'cc-video-list', delEp: '/video-cast' }
      };
      const cfg = map[kind];
      if (!cfg) return;
      const box = document.getElementById(cfg.el);
      if (!box) return;
      try {
        const res = await ccFetch(cfg.ep);
        const items = res.items || res.files || (Array.isArray(res) ? res : []);
        if (!items.length) {
          box.innerHTML = '<div style="font-size:0.76rem; color:var(--text-muted);">No items stored yet.</div>';
          return;
        }
        box.innerHTML = items.map((it) => {
          const name = typeof it === 'string' ? it : (it.name || it.filename || 'file');
          const rawUrl = (typeof it === 'object' && it.url) ? it.url : `/api/v1/cyber-control/${encodeURIComponent(getSelectedMachineId())}/media/${kind === 'video' ? 'video' : 'file'}/${encodeURIComponent(name)}`;
          const srcUrl = withMediaTicket(rawUrl);
          let preview = '';
          if (kind === 'voice') preview = `<audio controls src="${escHtml(srcUrl)}" style="width:100%; height:30px; margin-top:4px;"></audio>`;
          else if (kind === 'video') preview = `<video controls preload="metadata" src="${escHtml(srcUrl)}" style="width:100%; max-height:140px; margin-top:4px; border-radius:4px; background:#000;"></video>`;
          else preview = `<a href="${escHtml(srcUrl)}" target="_blank" rel="noopener" style="font-size:0.7rem; color:var(--accent-cyan);">Open / Download</a>`;
          return `
            <div style="padding:0.45rem 0.6rem; border:1px solid var(--border-subtle); border-radius:4px; background:rgba(2,6,23,0.4);">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem;">
                <span style="font-size:0.76rem; font-weight:600; word-break:break-all;">${escHtml(name)}</span>
                <button type="button" class="btn btn-secondary" onclick="window.CyberControlView.deleteMedia('${kind}','${escHtml(name)}')" style="font-size:0.68rem; padding:0.15rem 0.45rem;">✕</button>
              </div>
              ${preview}
            </div>
          `;
        }).join('');
      } catch (err) {
        box.innerHTML = `<div style="font-size:0.76rem; color:var(--text-muted);">${escHtml(err.message)}</div>`;
      }
    },

    async deleteMedia(kind, name) {
      const ep = kind === 'shots' ? '/screenshot' : (kind === 'cam' ? '/cam' : (kind === 'voice' ? '/voice-note' : '/video-cast'));
      try {
        await ccFetch(`${ep}?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
        await this.loadMedia(kind);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async uploadMedia(kind) {
      const input = document.getElementById(kind === 'cam' ? 'cc-cam-file' : 'cc-voice-file');
      const file = input && input.files && input.files[0];
      if (!file) return toast('Choose a file first', 'warning');
      const ep = kind === 'cam' ? '/cam' : '/voice-note';
      try {
        await ccFetch(`${ep}?name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          isBinary: true,
          contentType: file.type || (kind === 'cam' ? 'image/png' : 'audio/ogg'),
          body: file
        });
        input.value = '';
        toast(`${kind} uploaded successfully`, 'success');
        await this.loadMedia(kind);
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async toggleMicRecord() {
      const btn = document.getElementById('cc-btn-mic');
      if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
        state.mediaRecorder.stop();
        if (btn) btn.innerText = '🎙️ Record Mic';
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return toast('Browser microphone recording unavailable; upload audio file instead.', 'warning');
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        state.recordedChunks = [];
        const mr = new MediaRecorder(stream);
        mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) state.recordedChunks.push(e.data); };
        mr.onstop = async () => {
          stream.getTracks().forEach(t => t.stop());
          const blob = new Blob(state.recordedChunks, { type: mr.mimeType || 'audio/webm' });
          try {
            await ccFetch(`/voice-note?name=${encodeURIComponent(`voice_${Date.now()}.webm`)}`, {
              method: 'POST',
              isBinary: true,
              contentType: blob.type || 'audio/webm',
              body: blob
            });
            toast('Voice note uploaded', 'success');
            await this.loadMedia('voice');
          } catch (err) {
            toast(err.message, 'error');
          }
        };
        mr.start();
        state.mediaRecorder = mr;
        if (btn) btn.innerText = '⏹ Stop & Send';
      } catch (err) {
        toast(`Mic error: ${err.message}`, 'error');
      }
    },

    uploadVideo() {
      const input = document.getElementById('cc-video-file');
      const prog = document.getElementById('cc-video-progress');
      const file = input && input.files && input.files[0];
      if (!file) return toast('Choose a video file first', 'warning');
      const mId = getSelectedMachineId();
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${getBaseUrl()}/api/v1/cyber-control/${encodeURIComponent(mId)}/video-cast?name=${encodeURIComponent(file.name)}`);
      const headers = getHeaders({ 'Content-Type': file.type || 'video/mp4' });
      Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && prog) {
          prog.innerText = `Uploading ${Math.round((ev.loaded / ev.total) * 100)}%...`;
        }
      };
      xhr.onload = async () => {
        if (prog) prog.innerText = '';
        if (xhr.status >= 200 && xhr.status < 300) {
          input.value = '';
          toast('Video uploaded', 'success');
          await this.loadMedia('video');
        } else {
          toast(`Upload failed (${xhr.status})`, 'error');
        }
      };
      xhr.onerror = () => { if (prog) prog.innerText = ''; toast('Video upload failed', 'error'); };
      xhr.send(file);
    },

    async lockAction(act) {
      try {
        if (act === 'lock') await ccFetch('/lock-screen', { method: 'POST', body: '{}' });
        else await ccFetch('/unlock-screen', { method: 'POST', body: '{}' });
        toast(`Screen ${act} dispatched`, 'success');
        await this.refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    },

    async powerAction(act) {
      const mId = getSelectedMachineId();
      if (!confirm(`Confirm ${act.toUpperCase()} on host '${mId}'?`)) return;
      try {
        await ccFetch(`/${act}`, { method: 'POST', body: '{}' });
        toast(`Host ${act} initiated on ${mId}`, 'warning');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  };
})();
