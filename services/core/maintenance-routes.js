/**
 * CyberVPS Space Station - Admin Maintenance Mode HTTP Router & Honest Notice Screen
 * Serves:
 *  - Public display-only CyberVPS maintenance notice screen (GET /maintenance)
 *  - Sanitized public status JSON (GET /api/v1/maintenance/public-status?machine_id=...)
 *  - Admin/RBAC-guarded management APIs (/api/v1/maintenance/*)
 */

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function renderPublicMaintenanceScreenHtml(initialState) {
  const safeId = escHtml(initialState.machine_id || 'host');
  const safeHost = escHtml(initialState.hostname || safeId);
  const safeMsg = escHtml(initialState.notice_message || 'Scheduled administrator maintenance is in progress.');
  const safePct = Math.max(0, Math.min(100, Number(initialState.progress_pct || 0)));
  const active = Boolean(initialState.active);
  const expiresIso = initialState.expires_at ? escHtml(initialState.expires_at) : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CyberVPS — System Under Administrator Maintenance</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%; height: 100%;
      font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
      color: #f8fafc;
      background: radial-gradient(circle at 20% 20%, #0d47a1 0%, #082f68 42%, #041630 100%);
      display: flex; align-items: center; justify-content: center;
      overflow: hidden;
    }
    .maintenance-shell {
      width: min(720px, 92vw);
      padding: 2.5rem 2.75rem;
      background: rgba(7, 22, 48, 0.72);
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 16px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(12px);
      text-align: center;
    }
    .brand-row {
      display: inline-flex; align-items: center; gap: 0.6rem;
      padding: 0.4rem 0.95rem; border-radius: 999px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: #7dd3fc; font-weight: 700; font-size: 0.8rem;
      letter-spacing: 0.08em; text-transform: uppercase;
      margin-bottom: 1.5rem;
    }
    .spinner {
      width: 52px; height: 52px; margin: 0 auto 1.25rem;
      border: 4px solid rgba(125, 211, 252, 0.22);
      border-top-color: #38bdf8;
      border-radius: 50%;
      animation: spin 1.1s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h1 { font-size: clamp(1.5rem, 3vw, 2.15rem); font-weight: 700; margin-bottom: 0.75rem; color: #ffffff; }
    .notice-box {
      background: rgba(15, 39, 74, 0.75);
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 10px;
      padding: 1rem 1.25rem;
      font-size: 0.98rem; line-height: 1.55; color: #e2e8f0;
      margin-bottom: 1.5rem;
    }
    .progress-wrap {
      width: 100%; height: 12px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.12); overflow: hidden;
      margin-bottom: 0.6rem;
    }
    .progress-fill {
      height: 100%; width: ${safePct}%;
      background: linear-gradient(90deg, #0284c7, #38bdf8, #22d3ee);
      transition: width 0.4s ease;
    }
    .meta-grid {
      display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.75rem; margin-top: 1.25rem;
    }
    .meta-card {
      padding: 0.75rem; border-radius: 8px;
      background: rgba(2, 12, 27, 0.45);
      border: 1px solid rgba(148, 163, 184, 0.18);
    }
    .meta-label { font-size: 0.72rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }
    .meta-val { font-size: 1.05rem; font-weight: 700; color: #f8fafc; margin-top: 0.25rem; font-variant-numeric: tabular-nums; }
    .footer-note { margin-top: 1.5rem; font-size: 0.78rem; color: #93c5fd; }
    @media (max-width: 600px) { .meta-grid { grid-template-columns: 1fr; } .maintenance-shell { padding: 1.5rem; } }
  </style>
</head>
<body>
  <main class="maintenance-shell">
    <div class="brand-row">
      <span>CyberVPS Space Station · Official Maintenance Notice</span>
    </div>
    <div class="spinner" id="mnt-spinner" style="display:${active ? 'block' : 'none'};"></div>
    <h1 id="mnt-heading">${active ? 'System Under Administrator Maintenance' : 'Maintenance Complete — Normal Access Active'}</h1>
    <div class="notice-box" id="mnt-message">${safeMsg}</div>
    <div class="progress-wrap"><div class="progress-fill" id="mnt-progress-bar"></div></div>
    <div style="font-size:0.85rem; color:#bae6fd;"><span id="mnt-pct-text">${safePct}%</span> Complete · Host: <strong>${safeHost}</strong></div>
    <div class="meta-grid">
      <div class="meta-card">
        <div class="meta-label">Remaining Time</div>
        <div class="meta-val" id="mnt-countdown">--:--</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Est. Completion</div>
        <div class="meta-val" id="mnt-eta">${expiresIso ? new Date(expiresIso).toLocaleTimeString() : 'Administrator Managed'}</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Session Status</div>
        <div class="meta-val" id="mnt-state">${active ? 'Maintenance Active' : 'Normal'}</div>
      </div>
    </div>
    <div class="footer-note">
      Preserving your active session and user files safely. Contact your CyberVPS system administrator if urgent access is required.
    </div>
  </main>
  <script>
    (function() {
      const machineId = ${JSON.stringify(initialState.machine_id || '')};
      let currentExpires = ${JSON.stringify(initialState.expires_at || null)};
      let currentActive = ${JSON.stringify(active)};

      function formatRemaining(ms) {
        if (ms <= 0) return '00:00';
        const sec = Math.floor(ms / 1000);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        const pad = n => String(n).padStart(2, '0');
        return h > 0 ? (h + ':' + pad(m) + ':' + pad(s)) : (pad(m) + ':' + pad(s));
      }

      function tickCountdown() {
        const el = document.getElementById('mnt-countdown');
        if (!el) return;
        if (!currentActive) { el.innerText = 'Completed'; return; }
        if (!currentExpires) { el.innerText = 'Manual'; return; }
        el.innerText = formatRemaining(Date.parse(currentExpires) - Date.now());
      }

      async function pollStatus() {
        if (!machineId) return;
        try {
          const r = await fetch('/api/v1/maintenance/public-status?machine_id=' + encodeURIComponent(machineId), { cache: 'no-store' });
          if (!r.ok) return;
          const d = await r.json();
          currentActive = Boolean(d.active);
          currentExpires = d.expires_at || null;
          document.getElementById('mnt-heading').innerText = currentActive ? (d.title || 'System Under Administrator Maintenance') : 'Maintenance Complete — Normal Access Restored';
          document.getElementById('mnt-message').innerText = currentActive ? (d.notice_message || '') : 'Administrator maintenance has finished. Normal session access has been restored.';
          document.getElementById('mnt-progress-bar').style.width = (d.progress_pct || (currentActive ? 0 : 100)) + '%';
          document.getElementById('mnt-pct-text').innerText = (d.progress_pct || (currentActive ? 0 : 100)) + '%';
          document.getElementById('mnt-eta').innerText = currentExpires ? new Date(currentExpires).toLocaleTimeString() : 'Administrator Managed';
          document.getElementById('mnt-state').innerText = currentActive ? 'Maintenance Active' : 'Normal';
          document.getElementById('mnt-spinner').style.display = currentActive ? 'block' : 'none';
          tickCountdown();
        } catch (_) {}
      }

      setInterval(tickCountdown, 1000);
      setInterval(pollStatus, 3000);
      tickCountdown();
    })();
  </script>
</body>
</html>`;
}

function createMaintenanceHandler(deps) {
  const { maintenance, verifyMutationOrigin } = deps;

  return async function handleMaintenanceHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    // 1. Public CyberVPS-branded Maintenance Notice Screen (display-only, no secrets)
    if (pathname === '/maintenance' && method === 'GET') {
      const mId = parsedUrl.searchParams.get('machine_id') || '';
      const state = mId ? maintenance.getPublicNoticeState(mId) : {
        machine_id: '',
        hostname: 'CyberVPS Host',
        active: false,
        status: 'idle',
        title: 'System Under Administrator Maintenance',
        notice_message: 'Select a target machine (?machine_id=...) to view its live CyberVPS maintenance status.',
        progress_pct: 0,
        expires_at: null
      };
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(renderPublicMaintenanceScreenHtml(state));
      return true;
    }

    // 2. Sanitized public status JSON (strictly non-sensitive display fields only)
    if (pathname === '/api/v1/maintenance/public-status' && method === 'GET') {
      const mId = parsedUrl.searchParams.get('machine_id');
      if (!mId) {
        sendJson(res, 400, { ok: false, error: 'machine_id query parameter is required' });
        return true;
      }
      sendJson(res, 200, { ok: true, ...maintenance.getPublicNoticeState(mId) });
      return true;
    }

    if (!pathname.startsWith('/api/v1/maintenance')) return false;

    // CSRF / Origin validation on state-changing routes when Origin header is present
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && typeof verifyMutationOrigin === 'function') {
      const oc = verifyMutationOrigin(req);
      if (!oc.authorized) {
        sendJson(res, oc.status || 403, { ok: false, error: oc.error });
        return true;
      }
    }

    try {
      if (pathname === '/api/v1/maintenance/overview' && method === 'GET') {
        sendJson(res, 200, { ok: true, hosts: maintenance.listAll() });
        return true;
      }

      const prefix = '/api/v1/maintenance/';
      const rest = pathname.slice(prefix.length);
      const parts = rest.split('/').filter(Boolean);
      if (parts.length < 2) {
        sendJson(res, 404, { ok: false, error: 'Invalid maintenance route' });
        return true;
      }
      const machineId = decodeURIComponent(parts[0]);
      const actionPath = '/' + parts.slice(1).join('/');

      if (actionPath === '/status' && method === 'GET') {
        sendJson(res, 200, { ok: true, state: maintenance.getState(machineId) });
        return true;
      }

      if (actionPath === '/sessions' && method === 'GET') {
        const resSess = await maintenance.getSessions(machineId);
        sendJson(res, 200, resSess);
        return true;
      }

      if (actionPath === '/logs' && method === 'GET') {
        const s = maintenance.getState(machineId);
        sendJson(res, 200, { ok: true, machine_id: s.machine_id, activity_log: s.activity_log || [] });
        return true;
      }

      if (actionPath === '/activate' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.activate(machineId, body, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/schedule' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.schedule(machineId, body, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/update' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.updateProgress(machineId, body, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/deactivate' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.deactivate(machineId, { ...body, recovery: false }, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/recover' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.deactivate(machineId, { ...body, recovery: true, reason: body.reason || 'manual_recovery' }, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/sessions/terminate' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await maintenance.terminateSession(machineId, body, req.adminUser || 'admin');
        sendJson(res, 200, result);
        return true;
      }

      if (actionPath === '/bypass' && method === 'POST') {
        const body = await readJsonBody(req);
        const clientIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
        const result = maintenance.recordBypassAccess(machineId, body, req.adminUser || 'admin', clientIp);
        sendJson(res, 200, result);
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown maintenance endpoint: ${method} ${actionPath}` });
      return true;
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message || 'Maintenance operation failed' });
      return true;
    }
  };
}

module.exports = {
  createMaintenanceHandler,
  renderPublicMaintenanceScreenHtml
};
