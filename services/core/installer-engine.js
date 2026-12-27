/**
 * CYBERVPS PHASES 15-19 — ONE-CLICK INSTALLER LIFECYCLE, ENROLLMENT & HANDOVER ENGINE
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALLOWED_STATES = new Set([
  'INITIALIZED',
  'PREFLIGHT',
  'STANDARD_INSTALL_STARTED',
  'DEVICE_IDENTITY_READY',
  'ENROLLMENT_STARTED',
  'CONNECTION_PENDING',
  'CONNECTED_STANDARD',
  'ELEVATION_REQUESTED',
  'ELEVATION_DECLINED',
  'ADMIN_INSTALLING',
  'ADMIN_SERVICE_STARTING',
  'ADMIN_AUTHENTICATING',
  'ADMIN_MODE_ACTIVE',
  'BACKGROUND_MODULES_INSTALLING',
  'COMPLETE',
  'FAILED_RECOVERABLE',
  'ROLLBACK_PENDING',
  'ROLLED_BACK',
  'RECOVERY_REQUIRED',
  'OFFLINE_PENDING'
]);

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(Object.assign(new Error('Request payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function generateActivationCode() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const part = () => {
    let s = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) s += alphabet[bytes[i] % alphabet.length];
    return s;
  };
  return `CVPS-${part()}-${part()}`;
}

function readReleaseManifest(rootDir) {
  try {
    const manifestPath = path.join(rootDir, 'dist', 'windows', 'release-manifest.json');
    if (fs.existsSync(manifestPath)) {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    }
  } catch (_) {}
  return {
    product: 'CyberVPS Space Station',
    version: '2.3.0',
    platform: 'windows',
    architecture: 'x64',
    artifacts: []
  };
}

function deriveConnectionStatusLabel(m, latestTx) {
  const modules = (latestTx && Array.isArray(latestTx.modules)) ? latestTx.modules : [];
  const hasModuleFailures = modules.some(mod => mod && mod.status === 'failed');
  if (!m) {
    if (latestTx && (latestTx.state === 'OFFLINE_PENDING' || latestTx.state === 'ENROLLMENT_STARTED' || latestTx.state === 'CONNECTION_PENDING')) {
      return 'Pending Enrollment';
    }
    return 'Offline';
  }
  if (m.status === 'online') {
    if (hasModuleFailures) return 'Partially Installed';
    const isAdminScope = m.install_scope === 'admin' || m.install_scope === 'machine' || m.is_elevated === true || (latestTx && latestTx.scope === 'machine');
    return isAdminScope ? 'Connected — Administrator Managed Mode' : 'Connected — Standard Mode';
  }
  if (latestTx && latestTx.state === 'OFFLINE_PENDING') return 'Pending Enrollment';
  return 'Offline';
}

function createInstallerHandler(deps) {
  const {
    db,
    rootDir,
    findMachine,
    sendAgentRequest,
    logAudit,
    savePersistentState,
    mintBootstrapCapability,
    verifyBootstrapTicket,
    verifyAdminAuthorization,
    verifyPairingOrEnrollToken
  } = deps;

  if (!db.enrollmentCodes) db.enrollmentCodes = new Map();
  if (!db.installerRuns) db.installerRuns = new Map();
  if (!db.installerDownloadHistory) db.installerDownloadHistory = [];
  if (!db.backgroundModules) db.backgroundModules = new Map();

  function authorizeInstallerCaller(req, body) {
    const adminCheck = verifyAdminAuthorization ? verifyAdminAuthorization(req) : null;
    if (adminCheck && adminCheck.authorized) return { ok: true, actor: adminCheck.user || 'admin', isAdmin: true };

    const tok = String(
      (body && (body.token || body.bootstrap_ticket)) ||
      req.headers['x-enrollment-token'] ||
      req.headers['x-cvps-pairing-key'] ||
      ''
    ).trim();
    if (tok) {
      if (tok.startsWith('cvps_boot_') && verifyBootstrapTicket) {
        const ver = verifyBootstrapTicket(tok);
        if (ver && ver.valid) return { ok: true, actor: 'bootstrap_ticket', isAdmin: false };
      }
      if (verifyPairingOrEnrollToken && verifyPairingOrEnrollToken(tok)) {
        return { ok: true, actor: 'enrolled_agent', isAdmin: false };
      }
    }
    return { ok: false };
  }

  return async function handleInstallerHttp(req, res, pathname) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // 1. One-time enrollment codes (CVPS-XXXX-XXXX)
      if (pathname === '/api/v1/installer/codes' && method === 'GET') {
        const list = Array.from(db.enrollmentCodes.values()).map(c => ({
          code_preview: c.used ? `${c.code.slice(0, 9)}****` : c.code,
          code: c.used ? undefined : c.code,
          org_id: c.org_id,
          device_group: c.device_group,
          scope_policy: c.scope_policy,
          feature_profile: c.feature_profile,
          expires_at: new Date(c.expires_at).toISOString(),
          used: Boolean(c.used),
          used_by_machine_id: c.used_by_machine_id || null,
          used_at: c.used_at || null,
          created_at: c.created_at
        }));
        sendJson(res, 200, { ok: true, codes: list });
        return true;
      }

      if (pathname === '/api/v1/installer/codes' && method === 'POST') {
        const body = await readJson(req);
        const ttlSec = Math.min(86400, Math.max(60, parseInt(body.ttl_sec || '1800', 10) || 1800));
        const code = generateActivationCode();
        const now = Date.now();
        const rec = {
          code,
          org_id: String(body.org_id || 'default').slice(0, 80),
          device_group: String(body.device_group || 'default').slice(0, 80),
          scope_policy: ['auto', 'user', 'machine'].includes(body.scope_policy) ? body.scope_policy : 'auto',
          feature_profile: String(body.feature_profile || 'standard_plus_support').slice(0, 80),
          created_by: req.adminUser || 'admin',
          expires_at: now + ttlSec * 1000,
          used: false,
          used_by_machine_id: null,
          used_at: null,
          created_at: new Date(now).toISOString()
        };
        db.enrollmentCodes.set(code, rec);
        if (savePersistentState) savePersistentState();
        logAudit('enrollment_code_issued', req.adminUser || 'admin', rec.org_id, `Issued single-use activation code (scope=${rec.scope_policy}, group=${rec.device_group}, ttl=${ttlSec}s)`);
        sendJson(res, 200, { ok: true, enrollment_code: code, code_record: { ...rec, expires_at: new Date(rec.expires_at).toISOString() } });
        return true;
      }

      if (pathname === '/api/v1/installer/codes/redeem' && method === 'POST') {
        const body = await readJson(req);
        const cleanCode = String(body.code || '').trim().toUpperCase();
        if (!cleanCode) throw Object.assign(new Error('Activation code is required'), { statusCode: 400 });
        const rec = db.enrollmentCodes.get(cleanCode);
        if (!rec) {
          logAudit('enrollment_code_rejected', 'installer', body.machine_id || 'unknown', 'Rejected unknown activation code', 'warning');
          throw Object.assign(new Error('Invalid enrollment code'), { statusCode: 403 });
        }
        if (rec.used) {
          logAudit('enrollment_code_replay_blocked', 'installer', body.machine_id || 'unknown', 'Blocked reuse of already-consumed activation code', 'critical');
          throw Object.assign(new Error('Enrollment code has already been used'), { statusCode: 403 });
        }
        if (rec.expires_at < Date.now()) {
          throw Object.assign(new Error('Enrollment code has expired'), { statusCode: 410 });
        }

        const machineId = String(body.machine_id || ('cvps_' + crypto.randomBytes(4).toString('hex'))).replace(/[^a-zA-Z0-9_\-]/g, '');
        rec.used = true;
        rec.used_by_machine_id = machineId;
        rec.used_at = new Date().toISOString();

        const ticketObj = mintBootstrapCapability
          ? mintBootstrapCapability({
              ttlSeconds: 1800,
              issuedBy: `code:${rec.org_id}`,
              meta: {
                machine_id: machineId,
                org_id: rec.org_id,
                device_group: rec.device_group,
                scope_policy: rec.scope_policy,
                feature_profile: rec.feature_profile,
                device_public_key: body.device_public_key ? String(body.device_public_key).slice(0, 2048) : null
              }
            })
          : { ticket: 'cvps_boot_' + crypto.randomBytes(12).toString('hex'), expires_at: new Date(Date.now() + 1800 * 1000).toISOString() };

        if (savePersistentState) savePersistentState();
        logAudit('enrollment_code_redeemed', 'installer', machineId, `Redeemed single-use activation code (org=${rec.org_id}, group=${rec.device_group})`);
        sendJson(res, 200, {
          ok: true,
          machine_id: machineId,
          org_id: rec.org_id,
          device_group: rec.device_group,
          scope_policy: rec.scope_policy,
          feature_profile: rec.feature_profile,
          bootstrap_ticket: ticketObj.ticket,
          expires_at: ticketObj.expires_at
        });
        return true;
      }

      // 2. Dashboard-Generated Preconfigured Installer (Short-Lived Authorization Only, Zero Permanent Secrets)
      if (pathname === '/api/v1/installer/generate' && method === 'POST') {
        const body = await readJson(req);
        const orgId = String(body.org_id || 'default').slice(0, 80);
        const deviceGroup = String(body.device_group || 'default').slice(0, 80);
        const scope = ['auto', 'user', 'machine'].includes(body.preferred_scope) ? body.preferred_scope : 'auto';
        const enrollmentMethod = ['code', 'dashboard', 'both'].includes(body.enrollment_method) ? body.enrollment_method : 'dashboard';
        const featureProfile = String(body.feature_profile || 'standard_plus_support').slice(0, 80);
        const arch = body.arch === 'arm64' ? 'arm64' : 'x64';
        const ttlSec = Math.min(86400, Math.max(120, parseInt(body.ttl_sec || '1800', 10) || 1800));
        const proto = req.headers['x-forwarded-proto'] || 'http';
        const host = req.headers.host || '127.0.0.1:8080';
        const serverUrl = `${proto}://${host}`;

        const ticketObj = mintBootstrapCapability
          ? mintBootstrapCapability({
              ttlSeconds: ttlSec,
              issuedBy: req.adminUser || 'dashboard',
              meta: { org_id: orgId, device_group: deviceGroup, scope_policy: scope, feature_profile: featureProfile }
            })
          : { ticket: 'cvps_boot_' + crypto.randomBytes(12).toString('hex'), expires_at: new Date(Date.now() + ttlSec * 1000).toISOString() };

        const manifest = readReleaseManifest(rootDir);
        const exeArtifact = (manifest.artifacts || []).find(a => a.filename === 'CyberVPS-Setup-x64.exe') || null;
        const msiArtifact = (manifest.artifacts || []).find(a => a.filename === 'CyberVPS-Host-Agent-x64.msi') || null;

        const entry = {
          id: 'instgen_' + crypto.randomBytes(4).toString('hex'),
          org_id: orgId,
          device_group: deviceGroup,
          preferred_scope: scope,
          enrollment_method: enrollmentMethod,
          feature_profile: featureProfile,
          arch,
          agent_version: manifest.version || '2.3.0',
          expires_at: ticketObj.expires_at,
          package_sha256: exeArtifact ? exeArtifact.sha256 : null,
          signature_status: exeArtifact ? exeArtifact.authenticode_status : 'NotSigned',
          generated_by: req.adminUser || 'admin',
          created_at: new Date().toISOString()
        };
        db.installerDownloadHistory.unshift(entry);
        if (db.installerDownloadHistory.length > 100) db.installerDownloadHistory.length = 100;
        if (savePersistentState) savePersistentState();

        logAudit('installer_package_generated', req.adminUser || 'admin', deviceGroup, `Generated preconfigured installer (${scope}, ${arch}, ttl=${ttlSec}s)`);
        sendJson(res, 200, {
          ok: true,
          installer: {
            ...entry,
            server_url: serverUrl,
            bootstrap_ticket: ticketObj.ticket,
            contains_permanent_secrets: false,
            exe_command: `CyberVPS-Setup-x64.exe --server "${serverUrl}" --token "${ticketObj.ticket}" --scope ${scope}`,
            ps1_command: `powershell -ExecutionPolicy Bypass -File install.ps1 -Server "${serverUrl}" -Ticket "${ticketObj.ticket}" -Scope ${scope}`,
            msi_command: `msiexec /i CyberVPS-Host-Agent-x64.msi /qn CYBERVPS_SERVER="${serverUrl}"`,
            exe_artifact: exeArtifact,
            msi_artifact: msiArtifact
          }
        });
        return true;
      }

      if (pathname === '/api/v1/installer/releases' && method === 'GET') {
        const manifest = readReleaseManifest(rootDir);
        sendJson(res, 200, {
          ok: true,
          release: manifest,
          download_history: db.installerDownloadHistory.slice(0, 30)
        });
        return true;
      }

      // 3. Transactional Installer State Machine & Performance Telemetry
      if (pathname === '/api/v1/installer/state' && method === 'POST') {
        const body = await readJson(req);
        const authCheck = authorizeInstallerCaller(req, body);
        if (!authCheck.ok) throw Object.assign(new Error('Unauthorized installer state update'), { statusCode: 401 });

        const jobId = String(body.install_job_id || ('tx_' + crypto.randomBytes(5).toString('hex'))).slice(0, 80);
        const state = ALLOWED_STATES.has(body.state) ? body.state : 'INITIALIZED';
        const scope = body.scope === 'machine' ? 'machine' : 'user';
        const existing = db.installerRuns.get(jobId) || {};
        const now = new Date().toISOString();

        const rec = {
          install_job_id: jobId,
          machine_id: body.machine_id || existing.machine_id || null,
          scope,
          state,
          enrollment_method: body.enrollment_method || existing.enrollment_method || 'code',
          org_id: body.org_id || existing.org_id || 'default',
          device_group: body.device_group || existing.device_group || 'default',
          os_info: body.os_info || existing.os_info || null,
          arch: body.arch || existing.arch || 'x64',
          installer_version: body.installer_version || existing.installer_version || '2.3.0',
          timing_metrics: { ...(existing.timing_metrics || {}), ...(body.timing_metrics || {}) },
          modules: Array.isArray(body.modules) ? body.modules : (existing.modules || []),
          error_message: body.error_message || null,
          created_at: existing.created_at || now,
          updated_at: now
        };
        db.installerRuns.set(jobId, rec);

        if (rec.machine_id) {
          const m = (findMachine && findMachine(rec.machine_id)) || db.machines.get(rec.machine_id);
          if (m) {
            m.install_scope = scope === 'machine' ? 'admin' : 'standard';
            m.install_job_id = jobId;
          }
          if (Array.isArray(rec.modules)) {
            db.backgroundModules.set(rec.machine_id, rec.modules);
          }
        }
        if (savePersistentState) savePersistentState();
        sendJson(res, 200, { ok: true, installation: rec });
        return true;
      }

      if (pathname.startsWith('/api/v1/installer/state/') && method === 'GET') {
        const jobId = decodeURIComponent(pathname.slice('/api/v1/installer/state/'.length));
        const tx = db.installerRuns.get(jobId);
        if (!tx) throw Object.assign(new Error('Installation transaction not found'), { statusCode: 404 });
        sendJson(res, 200, { ok: true, installation: tx });
        return true;
      }

      // 4. Seamless Standard -> Administrator Upgrade Handover
      if (pathname === '/api/v1/installer/handover' && method === 'POST') {
        const body = await readJson(req);
        const authCheck = authorizeInstallerCaller(req, body);
        if (!authCheck.ok) throw Object.assign(new Error('Unauthorized handover request'), { statusCode: 401 });
        if (!body.machine_id) throw Object.assign(new Error('machine_id is required'), { statusCode: 400 });

        const m = (findMachine && findMachine(body.machine_id)) || db.machines.get(body.machine_id);
        if (m) {
          m.install_scope = 'admin';
          m.is_elevated = true;
          m.service_pid = body.admin_pid || m.service_pid || null;
          m.last_handover_at = new Date().toISOString();
        }
        if (body.install_job_id && db.installerRuns.has(body.install_job_id)) {
          const tx = db.installerRuns.get(body.install_job_id);
          tx.scope = 'machine';
          tx.state = body.service_verified === true ? 'ADMIN_MODE_ACTIVE' : 'ADMIN_AUTHENTICATING';
          tx.updated_at = new Date().toISOString();
        }

        // Notify previous standard-user instance only when admin service is verified healthy
        let stepDownDispatched = false;
        if (body.service_verified === true && m && m.status === 'online' && sendAgentRequest) {
          await sendAgentRequest(m.id, 'InstallerHandoverStepDown', {
            keep_session_helper: true,
            new_admin_pid: body.admin_pid || null,
            machine_id: m.id
          }, 5000).catch(() => {});
          stepDownDispatched = true;
        }
        if (savePersistentState) savePersistentState();
        logAudit('installer_admin_handover', authCheck.actor, body.machine_id, `Handover Standard->Admin (verified=${Boolean(body.service_verified)}, stepDown=${stepDownDispatched})`);
        sendJson(res, 200, {
          ok: true,
          machine_id: body.machine_id,
          install_scope: 'admin',
          service_verified: Boolean(body.service_verified),
          step_down_dispatched: stepDownDispatched
        });
        return true;
      }

      // 5. Honest Deployment & Fleet Status Dashboard View
      if (pathname === '/api/v1/installer/status' && method === 'GET') {
        const runs = Array.from(db.installerRuns.values());
        const byMachine = new Map();
        for (const r of runs) {
          if (r.machine_id) byMachine.set(r.machine_id, r);
        }
        const devices = Array.from(db.machines.values()).map(m => {
          const tx = byMachine.get(m.id) || (m.install_job_id ? db.installerRuns.get(m.install_job_id) : null);
          return {
            machine_id: m.id,
            hostname: m.hostname || m.id,
            os: m.os,
            status_label: deriveConnectionStatusLabel(m, tx),
            scope: m.install_scope || (tx ? tx.scope : 'standard'),
            agent_version: m.agent_version || 'unknown',
            timing_metrics: tx ? tx.timing_metrics : null,
            modules: db.backgroundModules.get(m.id) || (tx ? tx.modules : []),
            last_seen: m.last_seen || null
          };
        });
        sendJson(res, 200, {
          ok: true,
          installations: runs.slice(-50),
          devices
        });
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
  createInstallerHandler,
  ALLOWED_STATES,
  generateActivationCode,
  deriveConnectionStatusLabel
};
