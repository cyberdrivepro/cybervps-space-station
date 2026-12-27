/**
 * CyberVPS Windows Platform - Infrastructure, Security, Registry & Event Viewer Routes (Phases 4 & 5)
 * Covers:
 * - Phase 4A: System Monitoring (live metrics, history ring, threshold alerts, transparent health score) & Hardware Inventory
 * - Phase 4B: Network Inventory (adapters/IP/DNS/gateway/routes/connections), Ping/Port Probes, Public IP, Windows Firewall Rules
 * - Phase 5A: Windows Security Center (Defender, Firewall profiles, Update summary, Users/Groups without passwords, Logins, Certs, Integrity)
 * - Phase 5B: Controlled Registry Manager (Browse, Export, Pre-edit Snapshot, Diff, Set/Restore w/ critical key protection + confirm)
 * - Phase 5C: Remote Windows Event Viewer (Application/System/Security/Setup/PowerShell logs, filtering, CSV/JSON export, error summary)
 */

const crypto = require('crypto');

const PROTECTED_REGISTRY_PREFIXES = [
  'HKLM\\SAM',
  'HKLM\\SECURITY',
  'HKEY_LOCAL_MACHINE\\SAM',
  'HKEY_LOCAL_MACHINE\\SECURITY',
  'HKLM\\SYSTEM\\CURRENTCONTROLSET\\CONTROL\\LSA',
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CURRENTCONTROLSET\\CONTROL\\LSA',
  'HKLM\\SYSTEM\\CURRENTCONTROLSET\\SERVICES\\CYBERVPSAGENT',
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CURRENTCONTROLSET\\SERVICES\\CYBERVPSAGENT',
  'HKLM\\SOFTWARE\\MICROSOFT\\WINDOWS NT\\CURRENTVERSION\\IMAGE FILE EXECUTION OPTIONS',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\MICROSOFT\\WINDOWS NT\\CURRENTVERSION\\IMAGE FILE EXECUTION OPTIONS',
  'HKLM\\SYSTEM\\CURRENTCONTROLSET\\CONTROL\\SESSION MANAGER\\KNOWNDLLS',
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CURRENTCONTROLSET\\CONTROL\\SESSION MANAGER\\KNOWNDLLS'
];

function isProtectedRegistryKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string' || rawKey.includes('\0') || rawKey.includes('..')) return true;
  const upper = rawKey.trim().replace(/\//g, '\\').replace(/\\+$/, '').toUpperCase();
  return PROTECTED_REGISTRY_PREFIXES.some(p => upper === p || upper.startsWith(p + '\\'));
}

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

function computeTransparentHealthScore(metrics) {
  const cpu = Number(metrics.cpu_pct || 0);
  const ram = Number(metrics.ram_pct || 0);
  const disk = Number(metrics.disk_pct || 0);
  const cpuPenalty = cpu > 90 ? 30 : (cpu > 75 ? 15 : 0);
  const ramPenalty = ram > 90 ? 30 : (ram > 80 ? 15 : 0);
  const diskPenalty = disk > 92 ? 25 : (disk > 85 ? 10 : 0);
  const score = Math.max(0, 100 - cpuPenalty - ramPenalty - diskPenalty);
  return {
    score,
    criteria: {
      cpu_pct: cpu, cpu_penalty: cpuPenalty,
      ram_pct: ram, ram_penalty: ramPenalty,
      disk_pct: disk, disk_penalty: diskPenalty
    }
  };
}

function createWindowsInfraHandler(deps) {
  const { sendAgentRequest, findMachine, db, logAudit, savePersistentState } = deps;

  if (!db.monitoringHistory) db.monitoringHistory = new Map();
  if (!db.alertRules) db.alertRules = new Map();
  if (!db.platformAlerts) db.platformAlerts = [];
  if (!db.registrySnapshots) db.registrySnapshots = new Map();

  function requireMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  function evaluateAlerts(machineId, metrics) {
    const triggered = [];
    for (const rule of db.alertRules.values()) {
      if (!rule.enabled) continue;
      const val = Number(metrics[rule.metric]);
      if (!Number.isFinite(val)) continue;
      const breach = rule.comparison === 'lt' ? (val < rule.threshold) : (val > rule.threshold);
      if (breach) {
        const alert = {
          id: 'alt_' + crypto.randomBytes(4).toString('hex'),
          machine_id: machineId,
          rule_id: rule.id,
          rule_name: rule.name,
          metric: rule.metric,
          value: val,
          threshold: rule.threshold,
          severity: val > 95 ? 'critical' : 'warning',
          message: `${rule.name}: ${rule.metric}=${val} breached threshold (${rule.comparison} ${rule.threshold})`,
          created_at: new Date().toISOString()
        };
        db.platformAlerts.unshift(alert);
        if (db.platformAlerts.length > 250) db.platformAlerts.length = 250;
        triggered.push(alert);
      }
    }
    return triggered;
  }

  return async function handleWindowsInfraHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // -----------------------------------------------------------------------
      // PHASE 4A: MONITORING & HARDWARE
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/monitoring/thresholds' && (method === 'GET' || method === 'POST')) {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, rules: Array.from(db.alertRules.values()) });
          return true;
        }
        const body = await readJson(req);
        if (!body.name || !body.metric || body.threshold === undefined) {
          throw Object.assign(new Error('name, metric, and threshold are required'), { statusCode: 400 });
        }
        const id = body.id || ('rule_' + crypto.randomBytes(4).toString('hex'));
        const rule = {
          id,
          name: String(body.name).slice(0, 120),
          metric: String(body.metric),
          threshold: Number(body.threshold),
          comparison: body.comparison === 'lt' ? 'lt' : 'gt',
          enabled: body.enabled !== false,
          created_at: new Date().toISOString()
        };
        db.alertRules.set(id, rule);
        if (savePersistentState) savePersistentState();
        sendJson(res, 200, { ok: true, rule });
        return true;
      }

      if (pathname === '/api/v1/monitoring/alerts' && method === 'GET') {
        const mFilter = parsedUrl.searchParams.get('machine_id');
        const list = mFilter ? db.platformAlerts.filter(a => a.machine_id === mFilter) : db.platformAlerts;
        sendJson(res, 200, { ok: true, alerts: list });
        return true;
      }

      if (pathname.startsWith('/api/v1/monitoring/')) {
        const rest = pathname.slice('/api/v1/monitoring/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];
          if (sub === 'metrics' && method === 'GET') {
            const metrics = await sendAgentRequest(m.id, 'SystemMonitoringProbe', {}, 12000);
            const health = computeTransparentHealthScore(metrics || {});
            const sample = { ...(metrics || {}), health_score: health.score, health_criteria: health.criteria, timestamp: new Date().toISOString() };
            if (!db.monitoringHistory.has(m.id)) db.monitoringHistory.set(m.id, []);
            const hist = db.monitoringHistory.get(m.id);
            hist.push(sample);
            if (hist.length > 120) hist.shift();
            const newAlerts = evaluateAlerts(m.id, sample);
            sendJson(res, 200, { ok: true, machine_id: m.id, metrics: sample, alerts_triggered: newAlerts });
            return true;
          }
          if (sub === 'history' && method === 'GET') {
            const hist = db.monitoringHistory.get(m.id) || [];
            sendJson(res, 200, { ok: true, machine_id: m.id, history: hist, alerts: db.platformAlerts.filter(a => a.machine_id === m.id) });
            return true;
          }
        }
      }

      if (pathname.startsWith('/api/v1/hardware/') && !pathname.endsWith('/deep') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/hardware/'.length).split('/')[0]);
        const m = requireMachine(mId);
        const hw = await sendAgentRequest(m.id, 'HardwareInventory', {}, 15000);
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(hw || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 4B: NETWORK MANAGER & WINDOWS FIREWALL
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/network/')) {
        const rest = pathname.slice('/api/v1/network/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];
          if (sub === 'overview' && method === 'GET') {
            const netInfo = await sendAgentRequest(m.id, 'NetworkInventory', {}, 12000);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(netInfo || {}) });
            return true;
          }
          if (sub === 'public-ip' && method === 'GET') {
            const pub = await sendAgentRequest(m.id, 'NetworkPublicIp', {}, 10000);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(pub || {}) });
            return true;
          }
          if (sub === 'ping' && method === 'POST') {
            const body = await readJson(req);
            if (!body.target) throw Object.assign(new Error('target host/IP required'), { statusCode: 400 });
            const resPing = await sendAgentRequest(m.id, 'NetworkPing', { target: body.target, count: body.count || 3 }, 15000);
            sendJson(res, 200, { ok: true, ...(resPing || {}) });
            return true;
          }
          if (sub === 'port-check' && method === 'POST') {
            const body = await readJson(req);
            if (!body.host || !body.port) throw Object.assign(new Error('host and port required'), { statusCode: 400 });
            const resPort = await sendAgentRequest(m.id, 'NetworkPortCheck', { host: body.host, port: parseInt(body.port, 10) }, 10000);
            sendJson(res, 200, { ok: true, ...(resPort || {}) });
            return true;
          }
        }
      }

      if (pathname.startsWith('/api/v1/firewall/')) {
        const rest = pathname.slice('/api/v1/firewall/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];
          if (sub === 'status' && method === 'GET') {
            const fw = await sendAgentRequest(m.id, 'FirewallStatus', {}, 12000);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(fw || {}) });
            return true;
          }
          if (sub === 'rules' && method === 'POST') {
            const body = await readJson(req);
            if (!body.action || !body.name) throw Object.assign(new Error('action and rule name required'), { statusCode: 400 });
            const ruleName = String(body.name).trim();
            if (!/^[A-Za-z0-9 _.\-()]{1,120}$/.test(ruleName)) {
              throw Object.assign(new Error('Invalid firewall rule name format'), { statusCode: 400 });
            }
            const resFw = await sendAgentRequest(m.id, 'FirewallRuleManage', { ...body, name: ruleName }, 12000);
            logAudit('firewall_rule_managed', req.adminUser || 'admin', m.id, `Firewall ${body.action} rule '${ruleName}'`, 'warning');
            sendJson(res, 200, { ok: true, ...(resFw || {}) });
            return true;
          }
        }
      }

      // -----------------------------------------------------------------------
      // PHASE 5A: WINDOWS SECURITY CENTER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/security/') && pathname.endsWith('/center') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/security/'.length, -'/center'.length));
        const m = requireMachine(mId);
        const sec = await sendAgentRequest(m.id, 'WindowsSecurityCenter', {}, 15000);
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(sec || {}) });
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 5B: CONTROLLED REGISTRY MANAGER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/registry/')) {
        const rest = pathname.slice('/api/v1/registry/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];
          if (sub === 'browse' && method === 'GET') {
            const keyPath = parsedUrl.searchParams.get('path') || 'HKLM\\SOFTWARE';
            const data = await sendAgentRequest(m.id, 'RegistryBrowse', { path: keyPath }, 12000);
            sendJson(res, 200, { ok: true, ...(data || {}) });
            return true;
          }
          if (sub === 'export' && method === 'GET') {
            const keyPath = parsedUrl.searchParams.get('path');
            if (!keyPath) throw Object.assign(new Error('path query required'), { statusCode: 400 });
            const data = await sendAgentRequest(m.id, 'RegistryBrowse', { path: keyPath, include_export: true }, 12000);
            sendJson(res, 200, { ok: true, exported_at: new Date().toISOString(), ...(data || {}) });
            return true;
          }
          if (sub === 'snapshots' && method === 'GET') {
            const list = Array.from(db.registrySnapshots.values()).filter(s => s.machine_id === m.id);
            sendJson(res, 200, { ok: true, snapshots: list });
            return true;
          }
          if (sub === 'set' && method === 'POST') {
            const body = await readJson(req);
            if (!body.path || !body.value_name) throw Object.assign(new Error('path and value_name required'), { statusCode: 400 });
            if (isProtectedRegistryKey(body.path)) {
              throw Object.assign(new Error(`Blocked edit to protected critical registry path '${body.path}'`), { statusCode: 403 });
            }
            if (body.confirm !== true) {
              throw Object.assign(new Error('Explicit administrator confirmation (confirm: true) is required before registry modification'), { statusCode: 400 });
            }
            // Capture pre-edit snapshot first
            const before = await sendAgentRequest(m.id, 'RegistryBrowse', { path: body.path }, 10000).catch(() => ({ values: [] }));
            const snapId = 'reg_' + crypto.randomBytes(4).toString('hex');
            db.registrySnapshots.set(snapId, {
              id: snapId,
              machine_id: m.id,
              key_path: body.path,
              before,
              reason: body.reason || 'Pre-modification backup',
              created_by: req.adminUser || 'admin',
              created_at: new Date().toISOString()
            });
            const setRes = await sendAgentRequest(m.id, 'RegistrySet', {
              path: body.path,
              value_name: body.value_name,
              value_type: body.value_type || 'REG_SZ',
              value_data: body.value_data
            }, 12000);
            const after = await sendAgentRequest(m.id, 'RegistryBrowse', { path: body.path }, 10000).catch(() => ({ values: [] }));
            logAudit('registry_modified', req.adminUser || 'admin', m.id, `Modified registry ${body.path}\\${body.value_name} (snapshot=${snapId})`, 'warning');
            sendJson(res, 200, { ok: true, snapshot_id: snapId, before, after, result: setRes });
            return true;
          }
          if (sub === 'restore' && method === 'POST') {
            const body = await readJson(req);
            if (!body.snapshot_id || body.confirm !== true) {
              throw Object.assign(new Error('snapshot_id and confirm: true required'), { statusCode: 400 });
            }
            const snap = db.registrySnapshots.get(body.snapshot_id);
            if (!snap || snap.machine_id !== m.id) throw Object.assign(new Error('Registry snapshot not found'), { statusCode: 404 });
            const resRestore = await sendAgentRequest(m.id, 'RegistryRestoreSnapshot', {
              key_path: snap.key_path,
              values: (snap.before && snap.before.values) || []
            }, 12000);
            logAudit('registry_restored', req.adminUser || 'admin', m.id, `Restored registry snapshot ${snap.id} for ${snap.key_path}`, 'warning');
            sendJson(res, 200, { ok: true, snapshot_id: snap.id, result: resRestore });
            return true;
          }
        }
      }

      // -----------------------------------------------------------------------
      // PHASE 5C: REMOTE EVENT VIEWER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/eventviewer/') && pathname.endsWith('/logs') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/eventviewer/'.length, -'/logs'.length));
        const m = requireMachine(mId);
        const logName = parsedUrl.searchParams.get('log_name') || 'System';
        const level = parsedUrl.searchParams.get('level') || '';
        const eventId = parsedUrl.searchParams.get('event_id') || '';
        const search = parsedUrl.searchParams.get('search') || '';
        const dateFrom = parsedUrl.searchParams.get('date_from') || '';
        const dateTo = parsedUrl.searchParams.get('date_to') || '';
        const limit = Math.min(200, Math.max(1, parseInt(parsedUrl.searchParams.get('limit') || '50', 10)));
        const fmt = parsedUrl.searchParams.get('format') || 'json';
        const evRes = await sendAgentRequest(m.id, 'EventLogQuery', { log_name: logName, level, event_id: eventId, search, date_from: dateFrom, date_to: dateTo, limit }, 15000);
        const events = (evRes && evRes.events) || [];
        if (fmt === 'csv') {
          const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
          const csv = ['TimeCreated,Id,Level,Provider,Message']
            .concat(events.map(e => [e.TimeCreated || '', e.Id || '', e.LevelDisplayName || '', e.ProviderName || '', e.Message || ''].map(escCsv).join(',')))
            .join('\r\n');
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${m.id}-${logName}.csv"` });
          res.end(csv);
          return true;
        }
        const summary = { critical: 0, error: 0, warning: 0, information: 0 };
        for (const ev of events) {
          const l = String(ev.LevelDisplayName || '').toLowerCase();
          if (l.includes('crit')) summary.critical++;
          else if (l.includes('err')) summary.error++;
          else if (l.includes('warn')) summary.warning++;
          else summary.information++;
        }
        sendJson(res, 200, { ok: true, machine_id: m.id, log_name: logName, severity_summary: summary, ...(evRes || {}) });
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
  createWindowsInfraHandler,
  isProtectedRegistryKey,
  computeTransparentHealthScore
};
