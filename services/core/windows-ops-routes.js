/**
 * CyberVPS Windows Platform - Operations Routes (Phases 2 & 3)
 * Covers:
 * - Phase 2: Enhanced Files (volumes, copy, sync, ACL view/edit w/ system guard),
 *   Script Engine (PowerShell/CMD/Python/Node/Git w/ cwd/env/timeout/cancel),
 *   Process Tree & Critical Process Guard, Windows Service Config/Recovery/Events,
 *   Approved Application Install/Uninstall (winget), Startup Apps & Crash Diagnostics.
 * - Phase 3: Multi-Monitor enumeration, Session Manager (RDP inspect, Home edition detection,
 *   disconnect, confirmed logoff).
 */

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

function isProtectedWindowsPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0') || rawPath.includes('..')) return true;
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true;
  const norm = trimmed.replace(/\//g, '\\').replace(/\\+$/, '').toUpperCase();
  if (!norm || /^[A-Z]:$/.test(norm)) return true;
  const protectedPrefixes = [
    'C:\\WINDOWS',
    'C:\\PROGRAM FILES',
    'C:\\PROGRAM FILES (X86)',
    'C:\\PROGRAMDATA\\MICROSOFT',
    'C:\\BOOT',
    'C:\\RECOVERY',
    'C:\\SYSTEM VOLUME INFORMATION',
    'C:\\$RECYCLE.BIN',
    '\\BIN', '\\SBIN', '\\USR', '\\ETC', '\\BOOT', '\\SYS', '\\PROC', '\\VAR', '\\LIB', '\\ROOT'
  ];
  return protectedPrefixes.some(p => norm === p || norm.startsWith(p + '\\'));
}

const PROTECTED_CRITICAL_SERVICES = new Set([
  'cybervpsagent', 'rpcss', 'windefend', 'eventlog', 'bfe', 'dnscache',
  'dhcp', 'plugplay', 'lsm', 'samss', 'wininit', 'termservice'
]);

function createWindowsOpsHandler(deps) {
  const { sendAgentRequest, findMachine, db, logAudit } = deps;

  function requireOnlineMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  return async function handleWindowsOpsHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // -----------------------------------------------------------------------
      // PHASE 2A: ENHANCED FILE MANAGER (Volumes, Copy, Sync, NTFS ACLs)
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/files/volumes' && method === 'GET') {
        const machineId = parsedUrl.searchParams.get('machine_id');
        const m = requireOnlineMachine(machineId);
        const result = await sendAgentRequest(m.id, 'FileVolumes', {}, 10000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/files/copy' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.source || !body.destination) throw Object.assign(new Error('source and destination required'), { statusCode: 400 });
        if (isProtectedWindowsPath(body.destination)) throw Object.assign(new Error('Blocked modification inside protected system path'), { statusCode: 400 });
        const result = await sendAgentRequest(m.id, 'FileCopy', body, 20000);
        logAudit('file_copied', req.adminUser || 'admin', m.id, `Copied ${body.source} -> ${body.destination}`);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/files/sync' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.source || !body.destination) throw Object.assign(new Error('source and destination required'), { statusCode: 400 });
        if (isProtectedWindowsPath(body.destination)) throw Object.assign(new Error('Blocked folder sync target inside protected system path'), { statusCode: 400 });
        const result = await sendAgentRequest(m.id, 'FileSync', body, 30000);
        logAudit('folder_synced', req.adminUser || 'admin', m.id, `Synced ${body.source} -> ${body.destination}`);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/files/acl' && method === 'GET') {
        const machineId = parsedUrl.searchParams.get('machine_id');
        const targetPath = parsedUrl.searchParams.get('path');
        const m = requireOnlineMachine(machineId);
        if (!targetPath) throw Object.assign(new Error('path query required'), { statusCode: 400 });
        const result = await sendAgentRequest(m.id, 'FileAclGet', { path: targetPath }, 10000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/files/acl' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.path || isProtectedWindowsPath(body.path)) {
          throw Object.assign(new Error('Valid non-system target path required'), { statusCode: 400 });
        }
        const result = await sendAgentRequest(m.id, 'FileAclSet', body, 12000);
        logAudit('file_acl_modified', req.adminUser || 'admin', m.id, `ACL action '${body.action || 'set'}' on ${body.path}`, 'warning');
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 2B: TERMINAL SCRIPT ENGINE (Run, Status, Cancel with Timeout/Env)
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/terminal/script/run' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.command && !body.script) throw Object.assign(new Error('command or script required'), { statusCode: 400 });
        const timeoutSec = Math.min(600, Math.max(1, parseInt(body.timeout_sec || '60', 10) || 60));
        const result = await sendAgentRequest(m.id, 'ScriptRun', {
          engine: body.engine || 'powershell',
          command: body.command || body.script,
          cwd: body.cwd || '',
          env: body.env || {},
          timeout_sec: timeoutSec,
          profile: body.profile || 'standard',
          background: Boolean(body.background)
        }, Math.min(30000, timeoutSec * 1000 + 3000));
        logAudit('script_executed', req.adminUser || 'admin', m.id, `Executed ${body.engine || 'powershell'} script (profile=${body.profile || 'standard'})`);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/terminal/script/status' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'ScriptStatus', { job_id: parsedUrl.searchParams.get('job_id') || '' }, 8000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/terminal/script/cancel' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        const result = await sendAgentRequest(m.id, 'ScriptCancel', { job_id: body.job_id }, 8000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 2C: PROCESS TREE & WINDOWS SERVICES DETAILS/CONFIG/EVENTS
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/processes/tree' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'ProcessTree', { search: parsedUrl.searchParams.get('search') || '' }, 10000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/services/config' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const svc = parsedUrl.searchParams.get('service_name');
        if (!svc) throw Object.assign(new Error('service_name required'), { statusCode: 400 });
        const result = await sendAgentRequest(m.id, 'ServiceDetails', { service_name: svc }, 10000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/services/config' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.service_name || !body.startup_type) throw Object.assign(new Error('service_name and startup_type required'), { statusCode: 400 });
        const svcName = String(body.service_name).trim();
        if (!/^[A-Za-z0-9_.\- ]{1,128}$/.test(svcName)) {
          throw Object.assign(new Error('Invalid service_name format'), { statusCode: 400 });
        }
        if (String(body.startup_type).toLowerCase() === 'disabled' && PROTECTED_CRITICAL_SERVICES.has(svcName.toLowerCase())) {
          throw Object.assign(new Error(`Blocked disabling protected critical service '${svcName}'`), { statusCode: 403 });
        }
        const result = await sendAgentRequest(m.id, 'ServiceConfigSet', { ...body, service_name: svcName }, 12000);
        logAudit('service_config_updated', req.adminUser || 'admin', m.id, `Service '${svcName}' startup=${body.startup_type}`, 'warning');
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/services/events' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'ServiceEvents', { limit: parseInt(parsedUrl.searchParams.get('limit') || '50', 10) }, 12000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 2D: APPLICATION STARTUP, CRASH DIAGNOSTICS & PACKAGE DEPLOYMENT
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/apps/startup' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'AppStartupList', {}, 10000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/apps/crash-diagnostics' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'AppCrashDiagnostics', { limit: parseInt(parsedUrl.searchParams.get('limit') || '25', 10) }, 12000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname === '/api/v1/apps/package/deploy' && method === 'POST') {
        const body = await readJson(req);
        const m = requireOnlineMachine(body.machine_id);
        if (!body.package_id || !/^[A-Za-z0-9._\-+]{1,160}$/.test(String(body.package_id).trim())) {
          throw Object.assign(new Error('Valid alphanumeric/dot package_id required'), { statusCode: 400 });
        }
        const pkgId = String(body.package_id).trim();
        const result = await sendAgentRequest(m.id, 'AppPackageAction', {
          action: body.action === 'uninstall' ? 'uninstall' : 'install',
          package_id: pkgId
        }, 30000);
        logAudit('app_package_deploy', req.adminUser || 'admin', m.id, `${body.action || 'install'} package=${pkgId}`);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 3: MULTI-MONITOR ENUMERATION & FULL RDP SESSION MANAGER
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/remote-desktop/monitors' && method === 'GET') {
        const m = requireOnlineMachine(parsedUrl.searchParams.get('machine_id'));
        const result = await sendAgentRequest(m.id, 'DesktopMonitors', {}, 8000);
        sendJson(res, 200, { ok: true, ...(result || {}) });
        return true;
      }

      if (pathname.startsWith('/api/v1/sessions/')) {
        const rest = pathname.slice('/api/v1/sessions/'.length).split('/').filter(Boolean);
        if (rest.length < 2) {
          sendJson(res, 404, { ok: false, error: 'Invalid sessions endpoint' });
          return true;
        }
        const mId = decodeURIComponent(rest[0]);
        const sub = rest[1];
        const m = requireOnlineMachine(mId);

        if (sub === 'inspect' && method === 'GET') {
          const [sessRes, deskRes] = await Promise.all([
            sendAgentRequest(m.id, 'SessionInspect', {}, 10000).catch(() => ({})),
            sendAgentRequest(m.id, 'DesktopStatus', {}, 8000).catch(() => ({}))
          ]);
          sendJson(res, 200, {
            ok: true,
            machine_id: m.id,
            hostname: m.hostname,
            os: m.os,
            sessions: (sessRes && sessRes.sessions) || (deskRes && deskRes.active_sessions) || [],
            rdp_config: (sessRes && sessRes.rdp_config) || (deskRes && deskRes.rdp) || {},
            edition_limitation: (sessRes && sessRes.edition_limitation) || null
          });
          return true;
        }

        if (sub === 'disconnect' && method === 'POST') {
          const body = await readJson(req);
          if (!body.session_id) throw Object.assign(new Error('session_id required'), { statusCode: 400 });
          const result = await sendAgentRequest(m.id, 'DesktopAction', {
            action: 'disconnect_session',
            params: { session_id: String(body.session_id) }
          }, 10000);
          logAudit('session_disconnected', req.adminUser || 'admin', m.id, `Disconnected RDP session ${body.session_id}`);
          sendJson(res, 200, { ok: true, ...(result || {}) });
          return true;
        }

        if (sub === 'logoff' && method === 'POST') {
          const body = await readJson(req);
          if (!body.session_id || body.confirm !== true) {
            throw Object.assign(new Error('session_id and explicit confirm: true are required for session logoff'), { statusCode: 400 });
          }
          const result = await sendAgentRequest(m.id, 'DesktopAction', {
            action: 'terminate_session',
            params: { session_id: String(body.session_id) }
          }, 10000);
          logAudit('session_logged_off', req.adminUser || 'admin', m.id, `Logged off session ${body.session_id}`, 'warning');
          sendJson(res, 200, { ok: true, ...(result || {}) });
          return true;
        }
      }

      return false;
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      return true;
    }
  };
}

module.exports = {
  createWindowsOpsHandler,
  isProtectedWindowsPath
};
