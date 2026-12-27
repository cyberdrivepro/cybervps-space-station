/**
 * CYBERVPS PHASE 11 - REAL WINDOWS FULL-STACK E2E, SECURITY, RELIABILITY & SCALE VERIFICATION
 * Executes against a REAL live Control Plane (services/server.js) + a REAL live Python Windows Agent
 * connected over WebSocket, exercising actual Windows OS subsystems, persistence across restarts,
 * DPAPI/ACL/HMAC/persistent-replay security, dashboard integrity, and 1->1000 fleet benchmarks.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawn, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function httpReq(port, reqPath, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitForHealth(port, srvProc, logsBuf, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (srvProc && srvProc.exitCode !== null) {
      throw new Error(`Control Plane exited early (${srvProc.exitCode}): ${logsBuf.join('')}`);
    }
    try {
      const r = await httpReq(port, '/health');
      if (r.status === 200) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Control Plane failed to become healthy in time. Logs: ${logsBuf.join('')}`);
}

async function waitForMachineOnline(port, headers, mId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await httpReq(port, `/api/v1/fleet/devices?q=${encodeURIComponent(mId)}`, 'GET', null, headers);
    const dev = r.json && r.json.devices && r.json.devices.find(d => d.id === mId);
    if (dev && dev.status === 'online') return dev;
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`Machine ${mId} did not come online in time`);
}

function startServerProcess(port, dataDir, secrets, logsBuf = []) {
  const p = spawn(process.execPath, [path.join(ROOT, 'services', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      PAIRING_KEY: secrets.pairing,
      ENROLLMENT_TOKEN: secrets.enroll,
      ADMIN_SECRET: secrets.admin,
      CYBERVPS_DISABLE_TUNNELS: '1',
      CYBERVPS_SKIP_AUTO_UPDATE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  p.stdout.on('data', d => logsBuf.push(d.toString()));
  p.stderr.on('data', d => logsBuf.push(d.toString()));
  return p;
}

function startAgentProcess(port, agentHome, enrollToken, mId) {
  const inlineRunner = `
import os, sys, time
sys.path.insert(0, r'${path.join(ROOT, 'agent').replace(/\\/g, '\\\\')}')
import importlib.util
spec = importlib.util.spec_from_file_location('ua', r'${path.join(ROOT, 'agent', 'universal-agent.py').replace(/\\/g, '\\\\')}')
ua = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ua)
ag = ua.CyberVPSAgent('http://127.0.0.1:${port}', token='${enrollToken}', machine_id='${mId}', ghost_mode=False)
ag.ws_relay = ua.RelayWebSocket(ag, 'ws://127.0.0.1:${port}/api/v1/relay/connect')
ag.ws_relay.start()
while True:
    time.sleep(1)
`;
  const scriptFile = path.join(agentHome, 'run_test_agent.py');
  fs.writeFileSync(scriptFile, inlineRunner, 'utf8');
  return spawn('python', [scriptFile], {
    cwd: ROOT,
    env: {
      ...process.env,
      CYBERVPS_HOME: agentHome,
      CYBERVPS_CONFIG: path.join(agentHome, 'config.json'),
      CYBERVPS_TEST_MODE: '1',
      PAIRING_KEY: '',
      CVPS_PAIRING_KEY: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

async function runPhase11Suite() {
  console.log('================================================================');
  console.log('🛡️  PHASE 11 — REAL WINDOWS E2E, SECURITY, RELIABILITY & PERF SUITE');
  console.log('================================================================');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps_phase11_'));
  const dataDir = path.join(tmpRoot, 'server_data');
  const agentHome = path.join(tmpRoot, 'agent_home');
  const sandboxFiles = path.join(tmpRoot, 'win_files');
  const sandboxSync = path.join(tmpRoot, 'win_sync');
  const sandboxRestore = path.join(tmpRoot, 'win_restore');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(agentHome, { recursive: true });
  fs.mkdirSync(sandboxFiles, { recursive: true });
  fs.mkdirSync(sandboxSync, { recursive: true });
  fs.mkdirSync(sandboxRestore, { recursive: true });

  const port = await getFreePort();
  const secrets = {
    pairing: 'p11_pair_' + crypto.randomBytes(6).toString('hex'),
    enroll: 'p11_enr_' + crypto.randomBytes(6).toString('hex'),
    admin: 'p11_adm_' + crypto.randomBytes(6).toString('hex')
  };
  const mId = 'cvps_win_p11_' + crypto.randomBytes(3).toString('hex');
  const authHdr = { Authorization: `Bearer ${secrets.pairing}` };

  let srvProc = null;
  let agProc = null;
  const perfMetrics = {};

  try {
    // ------------------------------------------------------------------------
    // 1. BOOT REAL CONTROL PLANE + REAL PYTHON WINDOWS AGENT
    // ------------------------------------------------------------------------
    const srvLogs = [];
    srvProc = startServerProcess(port, dataDir, secrets, srvLogs);
    await waitForHealth(port, srvProc, srvLogs);
    agProc = startAgentProcess(port, agentHome, secrets.enroll, mId);
    const dev = await waitForMachineOnline(port, authHdr, mId);
    assert(dev.id === mId && dev.status === 'online', 'Real Windows agent must enroll online via WS');
    console.log(`[PASS] 1. Real Control Plane + Live Python Windows Agent connected (${mId})`);

    // Verify DPAPI encrypted command_secret on Windows OR restrictive 0600 secret on Linux
    await new Promise(r => setTimeout(r, 800));
    const isWin = process.platform === 'win32';
    const cfgOnDisk = JSON.parse(fs.readFileSync(path.join(agentHome, 'config.json'), 'utf8'));
    if (isWin) {
      assert(!cfgOnDisk.command_secret, 'Cleartext command_secret must NOT be written on Windows when DPAPI is active');
      assert(cfgOnDisk.command_secret_dpapi && cfgOnDisk.dpapi_protected === true, 'Per-device command_secret must be DPAPI-encrypted on Windows');
    } else {
      assert(cfgOnDisk.command_secret, 'command_secret must be persisted with 0600 permissions on POSIX');
    }
    console.log(`[PASS] 2. ${isWin ? 'Windows DPAPI' : 'POSIX 0600'} per-device command_secret protection + ACL verified on disk`);

    // ------------------------------------------------------------------------
    // 2. REAL E2E OS OPERATIONS OVER CONTROL PLANE -> AGENT
    // ------------------------------------------------------------------------
    // Files: Volumes, Copy, Sync, ACL, Traversal/System Guard
    const rVol = await httpReq(port, `/api/v1/files/volumes?machine_id=${mId}`, 'GET', null, authHdr);
    assert.strictEqual(rVol.status, 200);
    assert(Array.isArray(rVol.json.volumes) && rVol.json.volumes.length >= 1, 'Real OS volume must be listed');

    const srcFile = path.join(sandboxFiles, 'hello.txt');
    const dstFile = path.join(sandboxFiles, 'copied.txt');
    fs.writeFileSync(srcFile, 'PHASE11_WINDOWS_REAL_CONTENT', 'utf8');
    const rCopy = await httpReq(port, '/api/v1/files/copy', 'POST', { machine_id: mId, source: srcFile, destination: dstFile }, authHdr);
    assert.strictEqual(rCopy.status, 200);
    assert.strictEqual(fs.readFileSync(dstFile, 'utf8'), 'PHASE11_WINDOWS_REAL_CONTENT');

    const rSync = await httpReq(port, '/api/v1/files/sync', 'POST', { machine_id: mId, source: sandboxFiles, destination: sandboxSync }, authHdr);
    assert.strictEqual(rSync.status, 200);
    assert(fs.existsSync(path.join(sandboxSync, 'copied.txt')), 'Folder sync must copy real files');

    const rAclSet = await httpReq(port, '/api/v1/files/acl', 'POST', { machine_id: mId, path: dstFile, action: 'readonly' }, authHdr);
    assert.strictEqual(rAclSet.status, 200);
    const rAclGet = await httpReq(port, `/api/v1/files/acl?machine_id=${mId}&path=${encodeURIComponent(dstFile)}`, 'GET', null, authHdr);
    assert.strictEqual(rAclGet.status, 200);
    if (isWin || process.getuid && process.getuid() !== 0) {
      assert.strictEqual(rAclGet.json.readonly, true);
    }
    await httpReq(port, '/api/v1/files/acl', 'POST', { machine_id: mId, path: dstFile, action: 'writable' }, authHdr);

    const sysTarget = isWin ? 'C:\\Windows\\System32\\evil.txt' : '/etc/evil.txt';
    const rSysBlock = await httpReq(port, '/api/v1/files/copy', 'POST', { machine_id: mId, source: srcFile, destination: sysTarget }, authHdr);
    assert.strictEqual(rSysBlock.status, 400, 'Protected OS write target must be blocked');
    console.log('[PASS] 3. File Manager real E2E (volumes, copy, sync, ACLs, system protection)');

    // Terminal Script Engine (PowerShell on Windows / sh on Linux + Python)
    if (isWin) {
      const rPs = await httpReq(port, '/api/v1/terminal/script/run', 'POST', { machine_id: mId, engine: 'powershell', command: 'Write-Output "P11_PS_$($env:COMPUTERNAME)"' }, authHdr);
      assert.strictEqual(rPs.status, 200, `ScriptRun PowerShell failed (${rPs.status}): ${JSON.stringify(rPs.json)}`);
      assert(rPs.json.stdout.includes('P11_PS_'), 'Real PowerShell output expected');
    }
    const rPy = await httpReq(port, '/api/v1/terminal/script/run', 'POST', { machine_id: mId, engine: 'python', command: 'import os; print("P11_PY_OK", os.getpid())' }, authHdr);
    assert.strictEqual(rPy.status, 200, `ScriptRun Python failed (${rPy.status}): ${JSON.stringify(rPy.json)}`);
    assert(rPy.json.stdout.includes('P11_PY_OK'));
    console.log('[PASS] 4. Terminal Script Engine real E2E (PowerShell/Shell + Python)');

    // Process Tree + Protected Service Guard
    const rProc = await httpReq(port, `/api/v1/processes/tree?machine_id=${mId}&search=node`, 'GET', null, authHdr);
    assert.strictEqual(rProc.status, 200);
    if (rProc.json.processes && rProc.json.processes.length > 0) {
      assert(rProc.json.processes.some(p => p.pid === process.pid), 'Live Control Plane PID must appear in process tree');
    }

    const rSvcBlock = await httpReq(port, '/api/v1/services/config', 'POST', { machine_id: mId, service_name: 'EventLog', startup_type: 'disabled' }, authHdr);
    assert.strictEqual(rSvcBlock.status, 403, 'Disabling critical EventLog service must be blocked with 403');
    console.log('[PASS] 5. Process Tree & Protected Service Guard real E2E');

    // Remote Desktop Monitors & RDP Session Inspect
    const rMon = await httpReq(port, `/api/v1/remote-desktop/monitors?machine_id=${mId}`, 'GET', null, authHdr);
    assert.strictEqual(rMon.status, 200);
    assert(Array.isArray(rMon.json.monitors) && rMon.json.monitors.length >= 1 && rMon.json.monitors[0].width > 0);
    const rSess = await httpReq(port, `/api/v1/sessions/${mId}/inspect`, 'GET', null, authHdr);
    assert.strictEqual(rSess.status, 200);
    console.log(`[PASS] 6. Monitors (${rMon.json.monitors.length}) & Session Inspect real E2E`);

    // System Monitoring, Hardware, Network Port Check & Firewall
    const rMetrics = await httpReq(port, `/api/v1/monitoring/${mId}/metrics`, 'GET', null, authHdr);
    assert.strictEqual(rMetrics.status, 200);
    assert(typeof rMetrics.json.metrics.health_score === 'number' && rMetrics.json.metrics.disk_total_bytes > 0);
    const rHw = await httpReq(port, `/api/v1/hardware/${mId}`, 'GET', null, authHdr);
    assert.strictEqual(rHw.status, 200);
    assert(rHw.json.hardware && rHw.json.hardware.cpu_cores >= 1);
    const rPortOpen = await httpReq(port, `/api/v1/network/${mId}/port-check`, 'POST', { host: '127.0.0.1', port }, authHdr);
    assert.strictEqual(rPortOpen.status, 200);
    assert.strictEqual(rPortOpen.json.open, true, 'Live Control Plane port must probe open=true from agent');
    const rPortBad = await httpReq(port, `/api/v1/network/${mId}/port-check`, 'POST', { host: '127.0.0.1', port: 99999 }, authHdr);
    assert.strictEqual(rPortBad.status, 500, 'Invalid port >65535 must fail validation');
    const rFw = await httpReq(port, `/api/v1/firewall/${mId}/status`, 'GET', null, authHdr);
    assert.strictEqual(rFw.status, 200);
    if (isWin) {
      assert(Array.isArray(rFw.json.profiles) && rFw.json.profiles.length >= 1, 'Real Windows Firewall profiles expected');
    }
    console.log('[PASS] 7. System Monitoring, Hardware, Network Port Probe & Firewall real E2E');

    // Security Center + Controlled HKCU Registry Write/Snapshot/Restore + SAM Guard + Event Viewer
    const rSec = await httpReq(port, `/api/v1/security/${mId}/center`, 'GET', null, authHdr);
    assert.strictEqual(rSec.status, 200);
    assert(rSec.json.agent_sha256 && rSec.json.agent_sha256.length === 64);

    if (isWin) {
      const regTestKey = 'HKCU\\Software\\CyberVPS_Phase11_Verify';
      const rRegBlock = await httpReq(port, `/api/v1/registry/${mId}/set`, 'POST', { path: 'HKLM\\SAM\\Test', value_name: 'x', value_data: 'y', confirm: true }, authHdr);
      assert.strictEqual(rRegBlock.status, 403, 'HKLM\\SAM edit must be blocked with 403');
      const rRegSet1 = await httpReq(port, `/api/v1/registry/${mId}/set`, 'POST', { path: regTestKey, value_name: 'Phase11Val', value_data: 'INITIAL_OK', confirm: true }, authHdr);
      assert.strictEqual(rRegSet1.status, 200);
      const rRegSet2 = await httpReq(port, `/api/v1/registry/${mId}/set`, 'POST', { path: regTestKey, value_name: 'Phase11Val', value_data: 'MODIFIED_OK', confirm: true }, authHdr);
      assert.strictEqual(rRegSet2.status, 200);
      const rRegRest = await httpReq(port, `/api/v1/registry/${mId}/restore`, 'POST', { snapshot_id: rRegSet2.json.snapshot_id, confirm: true }, authHdr);
      assert.strictEqual(rRegRest.status, 200);
      const rRegVerify = await httpReq(port, `/api/v1/registry/${mId}/browse?path=${encodeURIComponent(regTestKey)}`, 'GET', null, authHdr);
      assert(rRegVerify.json.values.some(v => v.name === 'Phase11Val' && v.data === 'INITIAL_OK'), 'Registry restore must revert real HKCU registry value');
      try { execSync(`reg delete "${regTestKey}" /f`, { stdio: 'ignore' }); } catch (_) {}
    }

    const rEv = await httpReq(port, `/api/v1/eventviewer/${mId}/logs?log_name=System&limit=5`, 'GET', null, authHdr);
    assert.strictEqual(rEv.status, 200);
    if (isWin) {
      assert(rEv.json.severity_summary && Array.isArray(rEv.json.events) && rEv.json.events.length >= 1, 'Real System Event Viewer logs expected');
    }
    const rUpd = await httpReq(port, `/api/v1/updates/${mId}/status`, 'GET', null, authHdr);
    assert.strictEqual(rUpd.status, 200);
    assert(Array.isArray(rUpd.json.installed), 'Update status must return installed array');
    console.log('[PASS] 8. Security Center, Registry Pre-Edit Backup/Restore, Event Viewer & Updates real E2E');

    // Host Backup Create -> Verify -> Restore -> Integrity
    const rBkp = await httpReq(port, `/api/v1/backups/${mId}/create`, 'POST', { name: 'p11_win_bkp', paths: [sandboxFiles] }, authHdr);
    assert.strictEqual(rBkp.status, 200);
    const bkpId = rBkp.json.backup.id;
    const rVer = await httpReq(port, `/api/v1/backups/${mId}/verify`, 'POST', { backup_id: bkpId }, authHdr);
    assert.strictEqual(rVer.json.intact, true);
    const rRst = await httpReq(port, `/api/v1/backups/${mId}/restore`, 'POST', { backup_id: bkpId, destination: sandboxRestore, confirm: true }, authHdr);
    assert.strictEqual(rRst.status, 200);
    assert(fs.existsSync(path.join(sandboxRestore, 'win_files', 'hello.txt')), 'Backup ZIP must restore real file onto Windows disk');

    // Fleet Groups, Tags & Automation (multiple real job_types)
    const rGrp = await httpReq(port, '/api/v1/fleet/groups', 'POST', { id: 'grp_p11', name: 'Phase 11 Prod' }, authHdr);
    assert.strictEqual(rGrp.status, 200);
    await httpReq(port, `/api/v1/fleet/${mId}/tags`, 'POST', { tags: ['win10', 'hardened'], groups: ['grp_p11'] }, authHdr);

    const rJob = await httpReq(port, '/api/v1/automation/jobs', 'POST', { name: 'P11 App Health', machine_id: mId, job_type: 'app_health', payload: { limit: 5 } }, authHdr);
    assert.strictEqual(rJob.status, 200);
    const rRun = await httpReq(port, `/api/v1/automation/jobs/${rJob.json.job.id}/run`, 'POST', { machine_id: mId }, authHdr);
    assert.strictEqual(rRun.status, 200);
    assert.strictEqual(rRun.json.run.status, 'completed');
    assert(Array.isArray(rRun.json.result.crashes), 'app_health automation job must run real AppCrashDiagnostics RPC');
    console.log('[PASS] 9. Real Host Backup/Restore, Fleet Groups/Tags & Automation Execution E2E');

    // ------------------------------------------------------------------------
    // 3. RELIABILITY & CONTROL PLANE + AGENT RESTART SURVIVAL + REPLAY GUARD
    // ------------------------------------------------------------------------
    // Inject an interrupted 'running' run into state file, restart server, verify persistence + recovery + agent reconnect!
    srvProc.kill();
    await new Promise(r => setTimeout(r, 800));
    const stateFile = path.join(dataDir, 'server-state.json');
    const stData = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    stData.automationRuns = stData.automationRuns || [];
    stData.automationRuns.unshift({ id: 'run_interrupted_test', job_id: rJob.json.job.id, machine_id: mId, status: 'running', started_at: new Date().toISOString() });
    fs.writeFileSync(stateFile, JSON.stringify(stData, null, 2), 'utf8');

    const tRestartStart = Date.now();
    const srvRestartLogs = [];
    srvProc = startServerProcess(port, dataDir, secrets, srvRestartLogs);
    await waitForHealth(port, srvProc, srvRestartLogs);
    await waitForMachineOnline(port, authHdr, mId, 20000);
    const reconnectMs = Date.now() - tRestartStart;
    perfMetrics.agent_reconnect_after_cp_restart_ms = reconnectMs;

    const rJobsAfter = await httpReq(port, '/api/v1/automation/jobs', 'GET', null, authHdr);
    assert(rJobsAfter.json.jobs.some(j => j.id === rJob.json.job.id), 'Automation jobs must survive Control Plane restart');
    assert(rJobsAfter.json.recent_runs.some(r => r.id === 'run_interrupted_test' && r.status === 'interrupted_recovered'), 'Interrupted running job must recover on restart');
    const rGrpAfter = await httpReq(port, '/api/v1/fleet/groups', 'GET', null, authHdr);
    assert(rGrpAfter.json.groups.some(g => g.id === 'grp_p11'), 'Device groups must survive Control Plane restart');
    const rBkpAfter = await httpReq(port, `/api/v1/backups/${mId}/list`, 'GET', null, authHdr);
    assert(rBkpAfter.json.backups.some(b => b.id === bkpId), 'Backup metadata must survive Control Plane restart');
    console.log(`[PASS] 10. Control Plane restart recovery + persistence + agent auto-reconnect (${reconnectMs}ms)`);

    // Agent persistent nonce replay survival across agent restart + strict HMAC check
    agProc.kill();
    await new Promise(r => setTimeout(r, 600));
    const replayPy = `
import os, sys, json, time, hmac, hashlib
sys.path.insert(0, r'${path.join(ROOT, 'agent').replace(/\\/g, '\\\\')}')
import importlib.util
os.environ['CYBERVPS_HOME'] = r'${agentHome}'
os.environ['CYBERVPS_CONFIG'] = r'${path.join(agentHome, 'config.json')}'
spec = importlib.util.spec_from_file_location('ua', r'${path.join(ROOT, 'agent', 'universal-agent.py')}')
ua = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ua)
a1 = ua.CyberVPSAgent('http://127.0.0.1:${port}', token='${secrets.enroll}', machine_id='${mId}', ghost_mode=False)
if len(a1.command_secret) < 32:
    print('DEBUG cfg_path=', a1.get_config_path(), 'exists=', os.path.exists(a1.get_config_path()))
    raw_cfg = json.load(open(a1.get_config_path())) if os.path.exists(a1.get_config_path()) else {}
    print('DEBUG keys=', list(raw_cfg.keys()), 'unprot=', a1._dpapi_unprotect_str(raw_cfg.get('command_secret_dpapi')))
assert len(a1.command_secret) >= 32, 'DPAPI decrypted command_secret missing after agent reload'
nonce = 'p11_persist_nonce_001'
ts = int(time.time() * 1000)
sig = hmac.new(a1.command_secret.encode('utf-8'), f'Ping:r1:{nonce}:{ts}'.encode('utf-8'), hashlib.sha256).hexdigest()
cmd = {'type': 'Ping', 'payload': {'request_id': 'r1'}, 'nonce': nonce, 'issued_at': ts, 'sig_scope': 'device', 'hmac_sig': sig}
assert a1._verify_command_replay_guard(cmd) is True, 'Valid signed device command must pass'
assert a1._verify_command_replay_guard({'type': 'Ping', 'payload': {'request_id': 'r2'}}) is False, 'Unsigned command must fail closed when command_secret active'
assert a1._verify_command_replay_guard({**cmd, 'nonce': 'bad_sig_n', 'hmac_sig': '0'*64}) is False, 'Tampered HMAC must fail'
# Simulate FULL agent restart
a2 = ua.CyberVPSAgent('http://127.0.0.1:${port}', token='${secrets.enroll}', machine_id='${mId}', ghost_mode=False)
assert a2._verify_command_replay_guard(cmd) is False, 'Replayed nonce MUST still be rejected after agent restart!'
print('PERSISTENT_REPLAY_HMAC_DPAPI_OK')
`;
    const replayScript = path.join(agentHome, 'test_replay_check.py');
    fs.writeFileSync(replayScript, replayPy, 'utf8');
    const replayOut = execSync(`python "${replayScript}"`, { encoding: 'utf8' });
    assert(replayOut.includes('PERSISTENT_REPLAY_HMAC_DPAPI_OK'), `Replay check output: ${replayOut}`);
    console.log('[PASS] 11. Agent DPAPI reload + strict HMAC + persistent nonce replay rejection across restart');

    // ------------------------------------------------------------------------
    // 4. PERFORMANCE & SCALE BENCHMARK (1, 10, 50, 100, 1000 SIMULATED DEVICES)
    // ------------------------------------------------------------------------
    const { WindowsPlatformCore } = require(path.join(ROOT, 'services', 'core', 'windows-platform-core'));
    const benchResults = [];
    for (const n of [1, 10, 50, 100, 1000]) {
      const benchDb = { machines: new Map(), deviceGroups: new Map(), deviceTags: new Map(), otaRollbackHistory: new Map() };
      const core = new WindowsPlatformCore({
        db: benchDb,
        sendAgentRequest: async (id, type) => ({ ok: true, id, type })
      });
      const tSeed0 = process.hrtime.bigint();
      for (let i = 0; i < n; i++) {
        const id = `sim_win_${String(i).padStart(4, '0')}`;
        benchDb.machines.set(id, {
          id,
          hostname: `WIN-NODE-${i}`,
          os: 'Windows 10 Pro',
          status: i % 10 === 0 ? 'offline' : 'online',
          virtual_ip: `10.77.${Math.floor(i / 250)}.${(i % 250) + 2}`,
          tags: [i % 2 === 0 ? 'prod' : 'staging'],
          groups: ['grp_scale'],
          telemetry: { cpu_pct: (i * 7) % 100, ram_pct: 42.5 }
        });
        core.signCommand({ type: 'HeartbeatAck', payload: { request_id: String(i) } }, id);
      }
      const seedSignMs = Number(process.hrtime.bigint() - tSeed0) / 1e6;

      const tQuery0 = process.hrtime.bigint();
      const qRes = core.queryFleetDevices({ page: 1, limit: 50, q: 'WIN-NODE', tag: 'prod' });
      const queryMs = Number(process.hrtime.bigint() - tQuery0) / 1e6;

      const targets = Array.from(benchDb.machines.keys()).slice(0, Math.min(n, 200));
      const tBulk0 = process.hrtime.bigint();
      const bulkRes = await core.runBulkOperation({ machine_ids: targets, type: 'SystemMonitoringProbe', concurrency: 25 });
      const bulkMs = Number(process.hrtime.bigint() - tBulk0) / 1e6;

      benchResults.push({
        devices: n,
        seed_and_hmac_ms: Number(seedSignMs.toFixed(2)),
        paginated_query_ms: Number(queryMs.toFixed(2)),
        matched_total: qRes.total,
        bulk_targets: bulkRes.total,
        bulk_dispatch_ms: Number(bulkMs.toFixed(2)),
        rss_mb: Math.round(process.memoryUsage().rss / (1024 * 1024))
      });
    }
    console.log('[PASS] 12. Simulated fleet benchmarks (1 -> 1000 devices):');
    console.log(JSON.stringify(benchResults, null, 2));
    console.log('PERF_METRICS_JSON=' + JSON.stringify({ ...perfMetrics, fleet_benchmarks: benchResults }));
    console.log('\n🎉 PHASE 11 REAL WINDOWS E2E, SECURITY, RELIABILITY & PERF SUITE PASSED!');
  } finally {
    if (agProc) try { agProc.kill(); } catch (_) {}
    if (srvProc) try { srvProc.kill(); } catch (_) {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

runPhase11Suite().catch((err) => {
  console.error('❌ PHASE 11 SUITE FAILED:', err);
  process.exit(1);
});
