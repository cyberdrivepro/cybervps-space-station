/**
 * CyberVPS 5-in-1 Competitive Differentiators:
 * 1. Smart Remote Quality Engine (adaptive FPS/quality/scale)
 * 2. Session Permission Profiles & Authorized Privacy Mode
 * 3. Remote File Search Engine & Transfer Queue
 * 4. Deep Hardware / BIOS / SMART / Out-of-Band (Intel AMT/IPMI) Detection
 * 5. AI Remote Copilot (Strictly read-only telemetry diagnosis + preview script)
 * 6. Multi-PC Wall Grid Endpoint
 */

const crypto = require('crypto');
const { isProtectedWindowsPath } = require('./windows-ops-routes');

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      raw += c.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

const DEFAULT_PERMISSION_PROFILES = {
  viewer: { screen_view: true, mouse: false, keyboard: false, clipboard: false, file_transfer: false, audio: false, terminal: false, privacy_mode: false },
  support: { screen_view: true, mouse: true, keyboard: true, clipboard: true, file_transfer: true, audio: false, terminal: false, privacy_mode: false },
  technician: { screen_view: true, mouse: true, keyboard: true, clipboard: true, file_transfer: true, audio: true, terminal: true, privacy_mode: false },
  administrator: { screen_view: true, mouse: true, keyboard: true, clipboard: true, file_transfer: true, audio: true, terminal: true, privacy_mode: true }
};

function computeAdaptiveQuality({ rtt_ms = 25, cpu_pct = 20, bandwidth_kbps = 15000, high_motion = false }) {
  const rtt = Math.max(1, Number(rtt_ms) || 25);
  const cpu = Math.max(0, Math.min(100, Number(cpu_pct) || 0));
  const bw = Math.max(128, Number(bandwidth_kbps) || 15000);

  let preset = 'balanced';
  let targetFps = 30;
  let jpegQuality = 75;
  let scale = 1.0;

  if (bw < 1500 || rtt > 220 || cpu > 85) {
    preset = 'low_bandwidth_safe';
    targetFps = cpu > 90 ? 8 : 12;
    jpegQuality = 45;
    scale = 0.65;
  } else if (bw > 10000 && rtt < 50 && cpu < 60) {
    preset = high_motion ? 'smooth_60' : 'crisp_hd';
    targetFps = high_motion ? 60 : 30;
    jpegQuality = high_motion ? 72 : 88;
    scale = 1.0;
  } else if (rtt > 100 || cpu > 70) {
    preset = 'adaptive_throttle';
    targetFps = 20;
    jpegQuality = 62;
    scale = 0.85;
  }

  return {
    preset,
    target_fps: targetFps,
    jpeg_quality: jpegQuality,
    scale,
    inputs: { rtt_ms: rtt, cpu_pct: cpu, bandwidth_kbps: bw, high_motion: Boolean(high_motion) }
  };
}

function create5in1Handler(deps) {
  const { db, findMachine, sendAgentRequest, logAudit, savePersistentState } = deps;

  if (!db.desktopPermissions) db.desktopPermissions = new Map();
  if (!db.fileTransfers) db.fileTransfers = new Map();
  if (!db.copilotReports) db.copilotReports = [];

  function requireMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  return async function handle5in1Http(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // 1. Smart Remote Quality Engine
      if (pathname === '/api/v1/desktop/quality-recommend' && method === 'POST') {
        const body = await readJson(req);
        const rec = computeAdaptiveQuality(body || {});
        if (body.machine_id && body.apply === true) {
          const m = requireMachine(body.machine_id);
          await sendAgentRequest(m.id, 'RemoteDesktopSetQuality', { fps: rec.target_fps, quality: rec.jpeg_quality, scale: rec.scale }, 6000).catch(() => {});
        }
        sendJson(res, 200, { ok: true, recommendation: rec });
        return true;
      }

      // 2. Session Permission Profiles & Authorized Privacy Mode
      if (pathname === '/api/v1/desktop/permissions' && method === 'GET') {
        const mId = parsedUrl.searchParams.get('machine_id') || 'default';
        const policy = db.desktopPermissions.get(mId) || { machine_id: mId, profile: 'support', ...DEFAULT_PERMISSION_PROFILES.support, presets: DEFAULT_PERMISSION_PROFILES };
        sendJson(res, 200, { ok: true, policy, presets: DEFAULT_PERMISSION_PROFILES });
        return true;
      }

      if (pathname === '/api/v1/desktop/permissions' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        const profileName = DEFAULT_PERMISSION_PROFILES[body.profile] ? body.profile : 'support';
        const base = DEFAULT_PERMISSION_PROFILES[profileName];
        if (body.privacy_mode === true && body.remote_consent_notice !== true) {
          throw Object.assign(new Error('Privacy mode requires explicit remote_consent_notice: true and audit logging'), { statusCode: 400 });
        }
        const policy = {
          machine_id: m.id,
          profile: profileName,
          screen_view: body.screen_view !== undefined ? Boolean(body.screen_view) : base.screen_view,
          mouse: body.mouse !== undefined ? Boolean(body.mouse) : base.mouse,
          keyboard: body.keyboard !== undefined ? Boolean(body.keyboard) : base.keyboard,
          clipboard: body.clipboard !== undefined ? Boolean(body.clipboard) : base.clipboard,
          file_transfer: body.file_transfer !== undefined ? Boolean(body.file_transfer) : base.file_transfer,
          audio: body.audio !== undefined ? Boolean(body.audio) : base.audio,
          terminal: body.terminal !== undefined ? Boolean(body.terminal) : base.terminal,
          privacy_mode: Boolean(body.privacy_mode),
          updated_by: req.adminUser || 'admin',
          updated_at: new Date().toISOString()
        };
        db.desktopPermissions.set(m.id, policy);
        logAudit('desktop_permissions_updated', req.adminUser || 'admin', m.id, `Session policy profile=${profileName}, privacy_mode=${policy.privacy_mode}`, policy.privacy_mode ? 'warning' : 'info');
        sendJson(res, 200, { ok: true, policy });
        return true;
      }

      // 3. Remote File Search Engine & Transfer Queue
      if (pathname === '/api/v1/files/search' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        if (!body.root_path || isProtectedWindowsPath(body.root_path)) {
          throw Object.assign(new Error('Valid non-protected root_path required for file search'), { statusCode: 400 });
        }
        const resSearch = await sendAgentRequest(m.id, 'FileSearch', {
          root_path: body.root_path,
          query: String(body.query || '').slice(0, 120),
          extension: String(body.extension || '').slice(0, 20),
          min_bytes: Number(body.min_bytes || 0),
          max_results: Math.min(200, Math.max(1, parseInt(body.max_results || '50', 10) || 50))
        }, 15000);
        sendJson(res, 200, { ok: true, ...(resSearch || {}) });
        return true;
      }

      if (pathname === '/api/v1/files/transfers' && (method === 'GET' || method === 'POST')) {
        if (method === 'GET') {
          const mFilter = parsedUrl.searchParams.get('machine_id');
          let list = Array.from(db.fileTransfers.values());
          if (mFilter) list = list.filter(t => t.machine_id === mFilter);
          sendJson(res, 200, { ok: true, transfers: list });
          return true;
        }
        const body = await readJson(req);
        const action = String(body.action || 'enqueue');
        if (action === 'enqueue') {
          const m = requireMachine(body.machine_id);
          const tid = 'xfer_' + crypto.randomBytes(4).toString('hex');
          const rec = {
            id: tid,
            machine_id: m.id,
            direction: body.direction === 'download' ? 'download' : 'upload',
            source: String(body.source || ''),
            destination: String(body.destination || ''),
            total_bytes: Number(body.total_bytes || 0),
            transferred_bytes: 0,
            status: 'queued',
            retries: 0,
            sha256: body.sha256 || null,
            created_at: new Date().toISOString()
          };
          db.fileTransfers.set(tid, rec);
          sendJson(res, 200, { ok: true, transfer: rec });
          return true;
        }
        const tr = db.fileTransfers.get(body.transfer_id);
        if (!tr) throw Object.assign(new Error('Transfer not found'), { statusCode: 404 });
        if (action === 'pause') tr.status = 'paused';
        else if (action === 'resume') tr.status = 'active';
        else if (action === 'retry') { tr.status = 'queued'; tr.retries += 1; }
        else if (action === 'complete') { tr.status = 'completed'; tr.transferred_bytes = tr.total_bytes; }
        sendJson(res, 200, { ok: true, transfer: tr });
        return true;
      }

      // 4. Deep Hardware / BIOS / SMART / Out-of-Band Detection
      if (pathname.startsWith('/api/v1/hardware/') && pathname.endsWith('/deep') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/hardware/'.length, -'/deep'.length));
        const m = requireMachine(mId);
        const deep = await sendAgentRequest(m.id, 'HardwareDeepProbe', {}, 15000);
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(deep || {}) });
        return true;
      }

      // 5. AI Remote Copilot (Strictly Read-Only Diagnostics + Preview Script Only)
      if (pathname === '/api/v1/copilot/reports' && method === 'GET') {
        const mFilter = parsedUrl.searchParams.get('machine_id');
        const list = mFilter ? db.copilotReports.filter(r => r.machine_id === mFilter) : db.copilotReports;
        sendJson(res, 200, { ok: true, reports: list });
        return true;
      }

      if (pathname === '/api/v1/copilot/diagnose' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        const promptText = String(body.prompt || 'Diagnose overall system health').slice(0, 500);
        const lower = promptText.toLowerCase();

        const [metrics, procTree, evSys, netInfo] = await Promise.all([
          sendAgentRequest(m.id, 'SystemMonitoringProbe', {}, 12000).catch(() => ({})),
          sendAgentRequest(m.id, 'ProcessTree', { search: '' }, 10000).catch(() => ({ processes: [] })),
          sendAgentRequest(m.id, 'EventLogQuery', { log_name: 'System', level: 'error', limit: 15 }, 12000).catch(() => ({ events: [] })),
          sendAgentRequest(m.id, 'NetworkInventory', {}, 10000).catch(() => ({ adapters: [] }))
        ]);

        const findings = [];
        const suggestedActions = [];
        const cpu = Number(metrics.cpu_pct || 0);
        const ram = Number(metrics.ram_pct || 0);
        const disk = Number(metrics.disk_pct || 0);
        const errs = (evSys && evSys.events) || [];
        const topProcs = ((procTree && procTree.processes) || []).slice().sort((a, b) => (b.memory_mb || 0) - (a.memory_mb || 0)).slice(0, 5);

        if (cpu > 75 || lower.includes('slow') || lower.includes('cpu')) {
          findings.push(`CPU utilization measured at ${cpu}% across host processes.`);
          suggestedActions.push({ action: 'inspect_top_processes', preview_command: 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Name,Id,CPU,WS', requires_approval: false });
        }
        if (ram > 80 || lower.includes('mem') || lower.includes('ram')) {
          findings.push(`RAM utilization measured at ${ram}% (${Math.round((metrics.ram_available_bytes || 0) / (1024 * 1024))} MB free). Top consumers: ${topProcs.map(p => `${p.name}(${p.memory_mb}MB)`).join(', ')}`);
        }
        if (disk > 85 || lower.includes('disk') || lower.includes('storage')) {
          findings.push(`Primary volume utilization measured at ${disk}% (${Math.round((metrics.disk_free_bytes || 0) / (1024 * 1024 * 1024))} GB free).`);
          suggestedActions.push({ action: 'preview_temp_cleanup', preview_command: 'Get-ChildItem $env:TEMP -Recurse -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum', requires_approval: true });
        }
        if (errs.length > 0 || lower.includes('error') || lower.includes('log')) {
          findings.push(`Detected ${errs.length} recent System error events.`);
        }
        if (findings.length === 0) {
          findings.push(`System telemetry nominal: CPU ${cpu}%, RAM ${ram}%, Disk ${disk}%, Network adapters up=${((netInfo && netInfo.adapters) || []).filter(a => a.is_up).length}.`);
        }

        const report = {
          id: 'cop_' + crypto.randomBytes(4).toString('hex'),
          machine_id: m.id,
          prompt: promptText,
          mode: 'read_only_diagnostic',
          approval_required_for_changes: true,
          telemetry_snapshot: { cpu_pct: cpu, ram_pct: ram, disk_pct: disk, system_errors_count: errs.length },
          top_memory_processes: topProcs,
          findings,
          suggested_actions: suggestedActions,
          created_by: req.adminUser || 'admin',
          created_at: new Date().toISOString()
        };
        db.copilotReports.unshift(report);
        if (db.copilotReports.length > 100) db.copilotReports.length = 100;
        if (savePersistentState) savePersistentState();
        logAudit('ai_copilot_diagnose', req.adminUser || 'admin', m.id, `AI Copilot read-only diagnostic (${findings.length} findings)`);
        sendJson(res, 200, { ok: true, report });
        return true;
      }

      // 6. Multi-PC Wall Grid Endpoint
      if (pathname === '/api/v1/fleet/wall' && method === 'GET') {
        const limit = Math.min(25, Math.max(1, parseInt(parsedUrl.searchParams.get('limit') || '16', 10) || 16));
        const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10) || 1);
        const all = Array.from(db.machines.values());
        const offset = (page - 1) * limit;
        const tiles = all.slice(offset, offset + limit).map(m => ({
          id: m.id,
          hostname: m.hostname || m.id,
          os: m.os,
          os_version: m.os_version || '',
          status: m.status,
          virtual_ip: m.virtual_ip || null,
          cpu_pct: m.telemetry?.cpu_pct ?? m.cpu_usage ?? 0,
          ram_pct: m.telemetry?.ram_pct ?? 0,
          last_seen: m.last_seen,
          route_active: m.status === 'online' ? 'primary_relay' : 'offline'
        }));
        sendJson(res, 200, { ok: true, page, limit, total: all.length, online: all.filter(x => x.status === 'online').length, tiles });
        return true;
      }

      return false;
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      return true;
    }
  };
}

module.exports = {
  create5in1Handler,
  computeAdaptiveQuality,
  DEFAULT_PERMISSION_PROFILES
};
