/**
 * CyberVPS Phase 13 — High Availability, Operating Mode Detection, Tamper Protection & Managed Uninstall
 */

const crypto = require('crypto');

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

function createResilienceHandler(deps) {
  const { db, findMachine, sendAgentRequest, logAudit, savePersistentState, getSecret } = deps;

  if (!db.tamperEvents) db.tamperEvents = [];
  if (!db.uninstallTokens) db.uninstallTokens = new Map();

  function requireMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  function recordTamperEvent(machineId, eventType, severity, details, operator = 'system') {
    const ev = {
      id: 'tamp_' + crypto.randomBytes(4).toString('hex'),
      machine_id: machineId,
      event_type: eventType,
      severity: severity || 'info',
      details,
      operator,
      created_at: new Date().toISOString()
    };
    db.tamperEvents.unshift(ev);
    if (db.tamperEvents.length > 500) db.tamperEvents.length = 500;
    if (savePersistentState) savePersistentState();
    return ev;
  }

  return async function handleResilienceHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      if (pathname === '/api/v1/resilience/events' && method === 'GET') {
        const mFilter = parsedUrl.searchParams.get('machine_id');
        const list = mFilter ? db.tamperEvents.filter(e => e.machine_id === mFilter) : db.tamperEvents;
        sendJson(res, 200, { ok: true, events: list });
        return true;
      }

      if (!pathname.startsWith('/api/v1/resilience/')) return false;
      const rest = pathname.slice('/api/v1/resilience/'.length).split('/').filter(Boolean);
      if (rest.length !== 2) return false;
      const m = requireMachine(decodeURIComponent(rest[0]));
      const sub = rest[1];

      if (sub === 'status' && method === 'GET') {
        const probe = m.status === 'online'
          ? await sendAgentRequest(m.id, 'OperatingModeProbe', {}, 12000).catch(e => ({ error: e.message }))
          : { error: 'Agent offline' };
        sendJson(res, 200, {
          ok: true,
          machine_id: m.id,
          status: m.status,
          agent_version: m.agent_version,
          resilience: probe,
          recent_events: db.tamperEvents.filter(e => e.machine_id === m.id).slice(0, 20)
        });
        return true;
      }

      if (sub === 'verify-integrity' && method === 'POST') {
        const resInt = await sendAgentRequest(m.id, 'TamperIntegrityProbe', {}, 12000);
        const anomalies = (resInt && resInt.anomalies) || [];
        const severity = anomalies.length > 0 ? 'warning' : 'info';
        const ev = recordTamperEvent(m.id, anomalies.length ? 'tamper_anomaly_detected' : 'integrity_verified', severity, resInt, req.adminUser || 'admin');
        logAudit('agent_integrity_check', req.adminUser || 'admin', m.id, `Integrity check (${anomalies.length} anomalies)`, severity);
        sendJson(res, 200, { ok: true, event: ev, ...(resInt || {}) });
        return true;
      }

      if (sub === 'repair' && method === 'POST') {
        const body = await readJson(req);
        const resRep = await sendAgentRequest(m.id, 'RepairAgent', { source: body.source || 'canonical', re_apply_acl: true }, 20000);
        const ev = recordTamperEvent(m.id, 'agent_repair_triggered', 'info', resRep, req.adminUser || 'admin');
        logAudit('agent_repair', req.adminUser || 'admin', m.id, 'Triggered authorized transparent canonical repair');
        sendJson(res, 200, { ok: true, event: ev, ...(resRep || {}) });
        return true;
      }

      if (sub === 'uninstall-token' && method === 'POST') {
        const ttlSec = 300;
        const expMs = Date.now() + ttlSec * 1000;
        const expHex = Math.floor(expMs / 1000).toString(16);
        const nonce = crypto.randomBytes(6).toString('hex');
        const secret = String((getSecret && getSecret()) || m.command_secret || 'cybervps_uninst_secret');
        const sig = crypto.createHmac('sha256', secret).update(`uninst:${m.id}:${expHex}:${nonce}`).digest('hex').slice(0, 24);
        const token = `cvps_uninst_${expHex}_${nonce}_${sig}`;
        db.uninstallTokens.set(token, { machine_id: m.id, expires_at: expMs, used: false, issued_by: req.adminUser || 'admin' });
        recordTamperEvent(m.id, 'uninstall_token_issued', 'warning', { issued_by: req.adminUser || 'admin', expires_in_sec: ttlSec }, req.adminUser || 'admin');
        logAudit('uninstall_token_issued', req.adminUser || 'admin', m.id, 'Issued 5-minute single-use uninstall authorization token', 'warning');
        sendJson(res, 200, { ok: true, machine_id: m.id, uninstall_token: token, expires_at: new Date(expMs).toISOString() });
        return true;
      }

      if (sub === 'uninstall' && method === 'POST') {
        const body = await readJson(req);
        if (body.confirm !== true || !body.uninstall_token) {
          throw Object.assign(new Error('Explicit confirm: true and valid uninstall_token are required'), { statusCode: 400 });
        }
        const tokRec = db.uninstallTokens.get(body.uninstall_token);
        if (!tokRec || tokRec.machine_id !== m.id || tokRec.used || tokRec.expires_at < Date.now()) {
          throw Object.assign(new Error('Invalid, expired, or already-used uninstall authorization token'), { statusCode: 403 });
        }
        tokRec.used = true;
        recordTamperEvent(m.id, 'authorized_uninstall', 'warning', { authorized_by: req.adminUser || 'admin', reason: body.reason || 'admin_uninstall' }, req.adminUser || 'admin');
        const resUninst = await sendAgentRequest(m.id, 'UninstallAgent', {
          authorized: true,
          token: body.uninstall_token,
          reason: body.reason || 'Authorized dashboard uninstall'
        }, 15000);
        logAudit('agent_uninstall_authorized', req.adminUser || 'admin', m.id, 'Dispatched authorized CyberVPS Agent uninstall', 'warning');
        sendJson(res, 200, { ok: true, uninstalled: true, result: resUninst });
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
  createResilienceHandler
};
