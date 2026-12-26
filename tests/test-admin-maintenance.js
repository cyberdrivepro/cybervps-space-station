/**
 * Verification Suite for Admin Maintenance Mode (TEST 65)
 * Tests:
 *  - Honest CyberVPS-branded /maintenance screen & sanitized /public-status
 *  - Auth (401), Viewer RBAC (403), CSRF/Origin check (403)
 *  - Session detection & targeted-session scoping (never silent disconnect)
 *  - Explicit confirmation gate on session termination
 *  - Admin bypass verification + audit trail + background admin access
 *  - Real Python agent file read-only protection, global root rejection, ACL restoration & startup recovery
 *  - Automatic expiration watcher, server restart recovery, and manual recovery
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const { WebSocket } = require('ws');

const PORT_MAIN = parseInt(process.env.MNT_TEST_PORT || '18093', 10);
const PORT_RESTART = PORT_MAIN + 1;
const PAIRING_KEY = 'test_pair_key_123';
const VIEWER_KEY = 'test_viewer_key_mnt_123';
const ENROLL_TOKEN = 'test_enroll_token_mnt_123';

function httpReq(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const headers = { ...(opts.headers || {}) };
    if (!opts.skipAuth && !headers['X-CVPS-Pairing-Key'] && !headers['X-CVPS-Viewer-Key'] && !headers['Authorization']) {
      headers['X-CVPS-Pairing-Key'] = PAIRING_KEY;
    }
    const bodyBuf = opts.body === undefined
      ? null
      : (Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)));
    if (bodyBuf && !headers['Content-Length']) headers['Content-Length'] = bodyBuf.length;

    const req = http.request(u, { method: opts.method || 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function startServer(port, dataDir) {
  const proc = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      CYBERVPS_DATA_DIR: path.join(dataDir, '.cybervps'),
      PAIRING_KEY,
      VIEWER_KEY,
      ENROLLMENT_TOKEN: ENROLL_TOKEN,
      ENABLE_TUNNEL: 'false',
      STRICT_HA_REQUIRE_POSTGRES: 'false'
    },
    stdio: 'pipe'
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const h = await httpReq(`${baseUrl}/health`, { skipAuth: true });
      if (h.status === 200) return { proc, baseUrl };
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Server failed to boot on port ${port}`);
}

function testPythonAgentFileProtection() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-mnt-py-'));
  const targetDir = path.join(tmpRoot, 'shared_cfg');
  fs.mkdirSync(targetDir, { recursive: true });
  const cfgFile = path.join(targetDir, 'app.ini');
  fs.writeFileSync(cfgFile, 'mode=prod\nsecret=preserve_me\n', 'utf8');

  const pyScript = `
import json, os, sys, stat
sys.path.insert(0, os.path.join(r"${path.join(__dirname, '../agent').replace(/\\/g, '\\\\')}"))
# Load UniversalAgent methods safely without starting full daemon loop
with open(r"${path.join(__dirname, '../agent/universal-agent.py').replace(/\\/g, '\\\\')}", "r", encoding="utf-8") as f:
    src = f.read()
import types
ns = {"__name__": "agent_test_module", "os": os, "sys": sys, "time": __import__("time"), "json": json, "uuid": __import__("uuid"), "platform": __import__("platform"), "subprocess": __import__("subprocess"), "signal": __import__("signal"), "shutil": __import__("shutil"), "threading": __import__("threading")}
exec(compile(src, "universal-agent.py", "exec"), ns)
CyberVPSAgent = ns["CyberVPSAgent"]
dummy = object.__new__(CyberVPSAgent)
dummy.base_dir = r"${tmpRoot.replace(/\\/g, '\\\\')}"
dummy.maintenance_state_file = os.path.join(dummy.base_dir, "maintenance_state.json")
dummy.maintenance_acl_file = os.path.join(dummy.base_dir, "maintenance_acl_backup.json")
dummy.maintenance_notice_file = os.path.join(dummy.base_dir, "maintenance_notice.html")
dummy.maintenance_lock = __import__("threading").Lock()
dummy.maintenance_notice_pids = []

assert dummy._is_maintenance_safe_path("C:\\\\") is False
assert dummy._is_maintenance_safe_path("/") is False
assert dummy._is_maintenance_safe_path(r"${cfgFile.replace(/\\/g, '\\\\')}") is True

res = dummy._apply_maintenance_file_protection([r"${targetDir.replace(/\\/g, '\\\\')}"], "snap_test")
assert res["status"] == "protected" and res["protected_count"] >= 1, res

# Verify read-only blocks open for write
blocked = False
try:
    with open(r"${cfgFile.replace(/\\/g, '\\\\')}", "w") as wf:
        wf.write("tampered")
except PermissionError:
    blocked = True
assert blocked, "Protected file must reject write attempts during maintenance"

# Verify original content preserved and startup expiration recovery restores write access
with open(dummy.maintenance_state_file, "w") as f:
    json.dump({"active": True, "expires_at": "2020-01-01T00:00:00Z"}, f)
dummy._reconcile_maintenance_on_startup()
assert not os.path.exists(dummy.maintenance_acl_file), "Backup ACL file must clean up after recovery"
with open(r"${cfgFile.replace(/\\/g, '\\\\')}", "r+") as wf:
    content = wf.read()
    assert "preserve_me" in content
    wf.write("# restored ok\\n")
print("PYTHON_ACL_RECOVERY_OK")
`;

  try {
    const pyOut = execFileSync('python', ['-c', pyScript], { encoding: 'utf8' });
    assert(pyOut.includes('PYTHON_ACL_RECOVERY_OK'), `Python file protection verification failed: ${pyOut}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function run() {
  console.log('\n🧪 Running TEST 65: Admin Maintenance Mode Verification Suite...');
  testPythonAgentFileProtection();
  console.log('  ✅ Real Python agent file read-only ACL protection, root block & startup recovery verified.');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-mnt-srv-'));
  const restartDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-mnt-rec-'));
  const { proc, baseUrl } = await startServer(PORT_MAIN, dataDir);
  let procRestart = null;
  let agentWs = null;
  let recWs = null;

  try {
    const mId = 'mnt_win_node_1';

    // 1. Auth & RBAC & CSRF guards
    const unauth = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/status`, { skipAuth: true });
    assert.strictEqual(unauth.status, 401);

    const viewerRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/status`, {
      skipAuth: true, headers: { 'X-CVPS-Viewer-Key': VIEWER_KEY }
    });
    assert.strictEqual(viewerRes.status, 403, 'Viewer must receive 403 on maintenance API');

    const csrfBad = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.attacker.invalid' },
      body: { duration_minutes: 5 }
    });
    assert.strictEqual(csrfBad.status, 403, 'Untrusted Origin POST must fail CSRF check with 403');

    // 2. Enroll mock Windows host agent reporting 2 RDP sessions
    const rpcs = [];
    agentWs = new WebSocket(`${baseUrl.replace('http://', 'ws://')}/api/v1/relay/connect`, {
      headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN }
    });
    await new Promise((resolve, reject) => {
      agentWs.on('open', () => {
        agentWs.send(JSON.stringify({
          type: 'Auth',
          payload: { machine_id: mId, token: ENROLL_TOKEN, hostname: 'win-shared-rdp', os: 'Windows', arch: 'x64' }
        }));
        setTimeout(resolve, 250);
      });
      agentWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        const p = msg.payload || {};
        rpcs.push({ type: msg.type, payload: p });
        if (msg.type === 'MaintenanceSessions') {
          agentWs.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: {
              request_id: p.request_id,
              success: true,
              result: {
                sessions: [
                  { id: '1', user: 'alice', session_name: 'RDP-Tcp#0', state: 'Active', is_shared_rdp: true },
                  { id: '2', user: 'bob', session_name: 'RDP-Tcp#1', state: 'Active', is_shared_rdp: true }
                ],
                is_session_0: false,
                source: 'agent_live'
              }
            }
          }));
        } else if (msg.type === 'MaintenanceActivate') {
          agentWs.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: { request_id: p.request_id, success: true, result: { active: true, file_protection: { status: 'protected', protected_count: 1 } } }
          }));
        } else if (msg.type === 'MaintenanceDeactivate' || msg.type === 'MaintenanceRecover') {
          agentWs.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: { request_id: p.request_id, success: true, result: { active: false, restored_count: 1 } }
          }));
        } else if (msg.type === 'DesktopAction') {
          agentWs.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: { request_id: p.request_id, success: true, result: { message: 'Terminated' } }
          }));
        }
      });
      agentWs.on('error', reject);
    });

    // 3. Session listing & targeted session activation
    const sessList = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/sessions`);
    assert.strictEqual(sessList.status, 200);
    assert.strictEqual(sessList.json.sessions.length, 2);

    const actRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        duration_minutes: 10,
        target_scope: 'selected',
        target_sessions: [{ id: '1', user: 'alice', session_name: 'RDP-Tcp#0' }],
        notice_message: 'Database migration and service update in progress.',
        progress_pct: 35,
        file_protection: { enabled: true, paths: ['C:\\SharedConfigs\\prod.ini'] }
      }
    });
    assert.strictEqual(actRes.status, 200);
    assert.strictEqual(actRes.json.state.active, true);
    assert.strictEqual(actRes.json.state.target_sessions.length, 1);
    assert.strictEqual(actRes.json.state.target_sessions[0].id, '1');
    assert.strictEqual(actRes.json.state.file_protection.status, 'protected');

    const lastActRpc = rpcs.find(r => r.type === 'MaintenanceActivate');
    assert(lastActRpc && lastActRpc.payload.target_sessions.length === 1 && lastActRpc.payload.target_sessions[0].id === '1', 'Only selected session must receive activation');

    // 4. Honest /maintenance public HTML & sanitized public-status
    const htmlRes = await httpReq(`${baseUrl}/maintenance?machine_id=${mId}`, { skipAuth: true });
    assert.strictEqual(htmlRes.status, 200);
    assert(htmlRes.text.includes('CyberVPS Space Station'), 'Public notice must carry honest CyberVPS branding');
    assert(htmlRes.text.includes('System Under Administrator Maintenance'), 'Public notice heading missing');
    assert(!/microsoft|windows update|configuring windows/i.test(htmlRes.text), 'Must NEVER contain fake Windows Update text');

    const pubStat = await httpReq(`${baseUrl}/api/v1/maintenance/public-status?machine_id=${mId}`, { skipAuth: true });
    assert.strictEqual(pubStat.status, 200);
    assert.strictEqual(pubStat.json.active, true);
    assert.strictEqual(pubStat.json.target_sessions, undefined, 'Public status must never leak session IDs/users');
    assert.strictEqual(pubStat.json.file_protection, undefined, 'Public status must never leak protected file paths');

    // 5. Admin bypass audit log + explicit confirmed session termination
    const bypassRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/bypass`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { action: 'terminal_config_reload' }
    });
    assert.strictEqual(bypassRes.status, 200);
    assert.strictEqual(bypassRes.json.bypass_authorized, true);

    const logsRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/logs`);
    assert(logsRes.json.activity_log.some(l => l.action === 'maintenance_admin_bypass'), 'Bypass access must be audit logged');

    const termUnconfirmed = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/sessions/terminate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { session_id: '2', confirm: false }
    });
    assert.strictEqual(termUnconfirmed.status, 400, 'Session termination without confirm=true must be rejected');

    const termConfirmed = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/sessions/terminate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { session_id: '2', confirm: true, reason: 'Planned cleanup' }
    });
    assert.strictEqual(termConfirmed.status, 200);
    assert(rpcs.some(r => r.type === 'DesktopAction' && r.payload.action === 'terminate_session'));

    // 6. Manual deactivation & recovery
    const deactRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/deactivate`, { method: 'POST', body: '{}' });
    assert.strictEqual(deactRes.status, 200);
    assert.strictEqual(deactRes.json.state.active, false);
    assert.strictEqual(deactRes.json.state.file_protection.status, 'restored');

    // 7. Scheduled maintenance activation + automatic expiry watcher
    const soonIso = new Date(Date.now() + 900).toISOString();
    const schedRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/schedule`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { scheduled_start_at: soonIso, duration_minutes: 5, notice_message: 'Scheduled run' }
    });
    assert.strictEqual(schedRes.status, 200);
    assert.strictEqual(schedRes.json.state.status, 'scheduled');

    await new Promise(r => setTimeout(r, 1700));
    const afterSched = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/status`);
    assert.strictEqual(afterSched.json.state.active, true, 'Scheduled maintenance must auto-activate');

    const recRes = await httpReq(`${baseUrl}/api/v1/maintenance/${mId}/recover`, { method: 'POST', body: '{}' });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.json.state.status, 'recovered');
    assert.strictEqual(recRes.json.state.active, false);

    // 8. Control Plane crash/restart recovery test with expired persisted state
    const mntDir = path.join(restartDir, 'maintenance');
    fs.mkdirSync(mntDir, { recursive: true });
    fs.writeFileSync(path.join(mntDir, 'rec_node_1.json'), JSON.stringify({
      machine_id: 'rec_node_1',
      active: true,
      status: 'active',
      expires_at: new Date(Date.now() - 5000).toISOString(),
      file_protection: { enabled: true, paths: ['C:\\Temp\\cfg.ini'], snapshot_id: 'acl_crash1', status: 'protected' },
      activity_log: []
    }));

    const restarted = await startServer(PORT_RESTART, restartDir);
    procRestart = restarted.proc;
    const recStat = await httpReq(`${restarted.baseUrl}/api/v1/maintenance/rec_node_1/status`);
    assert.strictEqual(recStat.json.state.active, false);
    assert.strictEqual(recStat.json.state.status, 'expired');
    assert.strictEqual(recStat.json.state.recovered_from_restart, true);
    assert.strictEqual(recStat.json.state.pending_agent_sync, true);

    // Verify connecting agent receives MaintenanceRecover immediately on Auth
    const gotRecoverRpc = await new Promise((resolve, reject) => {
      recWs = new WebSocket(`${restarted.baseUrl.replace('http://', 'ws://')}/api/v1/relay/connect`, {
        headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN }
      });
      const timer = setTimeout(() => reject(new Error('Did not receive MaintenanceRecover on reconnect')), 5000);
      recWs.on('open', () => {
        recWs.send(JSON.stringify({
          type: 'Auth',
          payload: { machine_id: 'rec_node_1', token: ENROLL_TOKEN, hostname: 'rec-win', os: 'Windows', arch: 'x64' }
        }));
      });
      recWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'MaintenanceRecover') {
          recWs.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: msg.payload.request_id, success: true, result: { restored_count: 1 } } }));
          clearTimeout(timer);
          resolve(true);
        }
      });
      recWs.on('error', reject);
    });
    assert.strictEqual(gotRecoverRpc, true);

    console.log('✅ ALL ADMIN MAINTENANCE MODE TESTS PASSED (Notice, Scoping, RBAC, ACL Restore, Scheduling, Crash Recovery)');
  } finally {
    try { if (agentWs) agentWs.close(); } catch (_) {}
    try { if (recWs) recWs.close(); } catch (_) {}
    try { proc.kill(); } catch (_) {}
    try { if (procRestart) procRestart.kill(); } catch (_) {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(restartDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Admin Maintenance Mode test failed:', err);
  process.exit(1);
});
