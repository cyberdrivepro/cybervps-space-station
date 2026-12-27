/**
 * CYBERVPS PHASES 12-14 & 5-IN-1 - FULL-STACK REAL WINDOWS E2E & SECURITY VERIFICATION
 * Executes against a REAL live Control Plane (services/server.js) + REAL live Python Windows Agent.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Control Plane /health timeout');
}

async function run() {
  console.log('================================================================');
  console.log('🚀 PHASES 12-14 & 5-IN-1 REAL WINDOWS E2E VERIFICATION');
  console.log('================================================================');

  const port = await getFreePort();
  const crypto = require('crypto');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cybervps-p12-14-'));
  const dataDir = path.join(tmpDir, 'server-data');
  const agentHome = path.join(tmpDir, 'agent-home');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(agentHome, { recursive: true });

  const pairingKey = 'p12_pair_' + crypto.randomBytes(6).toString('hex');
  const enrollToken = 'p12_enr_' + crypto.randomBytes(6).toString('hex');
  const adminSecret = 'p12_adm_' + crypto.randomBytes(6).toString('hex');
  const serverLogs = [];
  const serverProc = spawn(process.execPath, [path.join(ROOT, 'services', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      CYBERVPS_STORAGE_ENGINE: 'sqlite',
      PAIRING_KEY: pairingKey,
      ENROLLMENT_TOKEN: enrollToken,
      ADMIN_SECRET: adminSecret,
      CYBERVPS_DISABLE_TUNNELS: '1',
      CYBERVPS_SKIP_AUTO_UPDATE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProc.stdout.on('data', d => serverLogs.push(d.toString()));
  serverProc.stderr.on('data', d => serverLogs.push(d.toString()));

  let agentProc = null;
  const agentLogs = [];

  try {
    await waitForHealth(port, serverProc, serverLogs, 15000);
    const authHdr = { Authorization: `Bearer ${pairingKey}`, 'X-Admin-Secret': adminSecret };

    const machineId = 'cvps_win_p12_' + crypto.randomBytes(3).toString('hex');
    const inlineRunner = `
import os, sys, time, importlib.util
spec = importlib.util.spec_from_file_location('ua', r'${path.join(ROOT, 'agent', 'universal-agent.py').replace(/\\/g, '\\\\')}')
ua = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ua)
ag = ua.CyberVPSAgent('http://127.0.0.1:${port}', token='${enrollToken}', machine_id='${machineId}', ghost_mode=False)
ag.ws_relay = ua.RelayWebSocket(ag, 'ws://127.0.0.1:${port}/api/v1/relay/connect')
ag.ws_relay.start()
while True:
    time.sleep(1)
`;
    const runnerPath = path.join(agentHome, 'run_p12_agent.py');
    fs.writeFileSync(runnerPath, inlineRunner, 'utf8');

    const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
    agentProc = spawn(pyCmd, [runnerPath], {
      cwd: ROOT,
      env: {
        ...process.env,
        CYBERVPS_HOME: agentHome,
        CYBERVPS_CONFIG: path.join(agentHome, 'config.json'),
        CYBERVPS_TEST_MODE: '1',
        PAIRING_KEY: '',
        CVPS_PAIRING_KEY: '',
        PYTHONIOENCODING: 'utf-8'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    agentProc.stdout.on('data', d => agentLogs.push(d.toString()));
    agentProc.stderr.on('data', d => agentLogs.push(d.toString()));

    let online = false;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const mRes = await httpReq(port, `/api/v1/fleet/devices?q=${encodeURIComponent(machineId)}`, 'GET', null, authHdr);
      const found = mRes.json && mRes.json.devices && mRes.json.devices.find(m => m.id === machineId && m.status === 'online');
      if (found) {
        online = true;
        break;
      }
      await new Promise(r => setTimeout(r, 300));
    }
    assert(online, `Real agent failed to register online: ${agentLogs.join('')} | srv=${serverLogs.join('')}`);
    console.log(`  ✅ Live agent ${machineId} connected to real Control Plane on port ${port}`);

    // Mint viewer session for RBAC check
    const viewerTokenResp = await httpReq(port, '/api/v1/auth/session', 'POST', { pairing_key: pairingKey, role: 'viewer' }).catch(() => null);

    // [1] Auth & RBAC enforcement
    console.log('  [1] Verifying Auth/RBAC gates on Phase 12-13 routes...');
    const unauthRes = await httpReq(port, `/api/v1/connectivity/${machineId}/protocols`, 'GET');
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated protocol probe must return 401');
    const unauthResil = await httpReq(port, `/api/v1/resilience/${machineId}/status`, 'GET');
    assert.strictEqual(unauthResil.status, 401, 'Unauthenticated resilience probe must return 401');
    if (viewerTokenResp && viewerTokenResp.json && viewerTokenResp.json.token) {
      const vHdr = { Authorization: `Bearer ${viewerTokenResp.json.token}` };
      const vRes = await httpReq(port, `/api/v1/resilience/${machineId}/uninstall-token`, 'POST', {}, vHdr);
      assert(vRes.status === 401 || vRes.status === 403, `Viewer must be denied uninstall-token (got ${vRes.status})`);
    }
    console.log('    ✅ Auth/RBAC gates verified.');

    // [2] Phase 12: Protocol Matrix, OpenSSH, WinRM probes (REAL Windows Execution)
    console.log('  [2] Verifying real ProtocolMatrixProbe, OpenSSH & WinRM status...');
    const protoRes = await httpReq(port, `/api/v1/connectivity/${machineId}/protocols`, 'GET', null, authHdr);
    assert.strictEqual(protoRes.status, 200);
    assert(protoRes.json && protoRes.json.protocols && protoRes.json.protocols.ssh_client, 'Protocol matrix must include ssh_client entry');
    assert(protoRes.json.protocols.rdp && protoRes.json.protocols.winrm && protoRes.json.protocols.smb_private, 'Protocol matrix must cover RDP/WinRM/SMB');
    assert(typeof protoRes.json.protocols.intel_amt_vpro.available === 'boolean', 'OOB AMT detection must return explicit boolean availability');

    const sshStat = await httpReq(port, `/api/v1/openssh/${machineId}/status`, 'GET', null, authHdr);
    assert.strictEqual(sshStat.status, 200);
    assert(typeof sshStat.json.openssh_client === 'boolean', 'OpenSSH client boolean status expected');

    const winrmStat = await httpReq(port, `/api/v1/winrm/${machineId}/status`, 'GET', null, authHdr);
    assert.strictEqual(winrmStat.status, 200);
    assert(typeof winrmStat.json.winrm_service_status === 'string', 'WinRM service status expected');
    console.log('    ✅ Real Windows protocol matrix, OpenSSH & WinRM probes verified.');

    // [3] Phase 12: SSH Profiles AES-256-GCM at rest + Zero Key Leakage + Known-Hosts TOFU / 409 Mismatch
    console.log('  [3] Verifying SSH Profiles encryption, zero leakage & Known-Hosts TOFU...');
    const fakeKey = '-----BEGIN OPENSSH PRIVATE KEY-----\nTOP_SECRET_UNIT_TEST_MATERIAL\n-----END OPENSSH PRIVATE KEY-----';
    const profRes = await httpReq(port, '/api/v1/ssh/profiles', 'POST', {
      machine_id: machineId,
      name: 'prod-jump-test',
      host: '10.10.10.50',
      port: 2222,
      username: 'opsadmin',
      private_key: fakeKey
    }, authHdr);
    assert.strictEqual(profRes.status, 200);
    assert(!JSON.stringify(profRes.json).includes('TOP_SECRET_UNIT_TEST_MATERIAL'), 'Private key must NEVER leak in HTTP response');
    assert(!profRes.json.profile.encrypted_key, 'Encrypted ciphertext must not be returned to browser');
    assert(profRes.json.profile.key_fingerprint && profRes.json.profile.key_fingerprint.startsWith('SHA256:'), 'Key fingerprint SHA256 must be returned');

    const listProf = await httpReq(port, '/api/v1/ssh/profiles', 'GET', null, authHdr);
    assert.strictEqual(listProf.status, 200);
    assert(!JSON.stringify(listProf.json).includes('TOP_SECRET_UNIT_TEST_MATERIAL'), 'GET profiles must never leak private key');

    const kh1 = await httpReq(port, '/api/v1/ssh/known-hosts/verify', 'POST', {
      host: '10.10.10.50',
      port: 2222,
      fingerprint_sha256: 'SHA256:FIRSTKEYFINGERPRINT111'
    }, authHdr);
    assert.strictEqual(kh1.status, 200);
    assert.strictEqual(kh1.json.status, 'pinned_tofu');

    const khMismatch = await httpReq(port, '/api/v1/ssh/known-hosts/verify', 'POST', {
      host: '10.10.10.50',
      port: 2222,
      fingerprint_sha256: 'SHA256:ROGUEKEYFINGERPRINT999'
    }, authHdr);
    assert.strictEqual(khMismatch.status, 409, 'Mismatched SSH host key must be blocked with 409');

    const khRotate = await httpReq(port, '/api/v1/ssh/known-hosts/verify', 'POST', {
      host: '10.10.10.50',
      port: 2222,
      fingerprint_sha256: 'SHA256:ROGUEKEYFINGERPRINT999',
      confirm_change: true
    }, authHdr);
    assert.strictEqual(khRotate.status, 200);

    const delProf = await httpReq(port, `/api/v1/ssh/profiles/${encodeURIComponent(profRes.json.profile.id)}`, 'DELETE', null, authHdr);
    assert.strictEqual(delProf.status, 200);
    console.log('    ✅ SSH profile encryption, zero leakage & Known-Hosts TOFU/409 verified.');

    // [4] Phase 12: 4-Path Connection Orchestrator + Failover + Persistent Idempotent Jobs
    console.log('  [4] Verifying 4-Path Orchestrator, Failover & Persistent Idempotent Jobs...');
    const routesRes = await httpReq(port, `/api/v1/connectivity/${machineId}/routes`, 'GET', null, authHdr);
    assert.strictEqual(routesRes.status, 200);
    assert.strictEqual(routesRes.json.paths.length, 4, '4-path connection orchestrator must expose 4 candidate paths');

    const foBad = await httpReq(port, `/api/v1/connectivity/${machineId}/failover`, 'POST', { target_route_id: 'path_3_secondary_relay' }, authHdr);
    assert.strictEqual(foBad.status, 409, 'Failover to unconfigured/unhealthy path must be rejected with 409');

    const foRes = await httpReq(port, `/api/v1/connectivity/${machineId}/failover`, 'POST', { target_route_id: 'path_2_primary_relay' }, authHdr);
    assert.strictEqual(foRes.status, 200);
    assert.strictEqual(foRes.json.switched_to, 'path_2_primary_relay');

    const diagRes = await httpReq(port, `/api/v1/connectivity/${machineId}/diagnostics`, 'GET', null, authHdr);
    assert.strictEqual(diagRes.status, 200);
    assert(diagRes.json.host_diagnostics, 'Live network diagnostics expected');

    // Persistent Jobs: expired check (410), idempotency dedup, real execution + attach
    const jobEngine = process.platform === 'win32' ? 'cmd' : 'bash';
    const expJob = await httpReq(port, '/api/v1/jobs', 'POST', {
      machine_id: machineId,
      engine: jobEngine,
      command: 'echo SHOULD_NOT_RUN',
      expires_at: new Date(Date.now() - 60000).toISOString()
    }, authHdr);
    assert.strictEqual(expJob.status, 410, 'Expired job must be rejected prior to execution with 410');

    const idemKey = 'idem_p12_' + Date.now();
    const job1 = await httpReq(port, '/api/v1/jobs', 'POST', {
      machine_id: machineId,
      engine: jobEngine,
      command: 'echo CYBERVPS_JOB_OK_77',
      idempotency_key: idemKey,
      ttl_sec: 120
    }, authHdr);
    assert.strictEqual(job1.status, 200);
    assert.strictEqual(job1.json.deduplicated, false);

    const job2 = await httpReq(port, '/api/v1/jobs', 'POST', {
      machine_id: machineId,
      engine: 'cmd',
      command: 'echo CYBERVPS_JOB_OK_77',
      idempotency_key: idemKey
    }, authHdr);
    assert.strictEqual(job2.status, 200);
    assert.strictEqual(job2.json.deduplicated, true);
    assert.strictEqual(job2.json.job.id, job1.json.job.id);

    let attached = null;
    for (let i = 0; i < 15; i++) {
      const a = await httpReq(port, `/api/v1/jobs/${job1.json.job.id}/attach`, 'GET', null, authHdr);
      if (a.json && a.json.job && a.json.job.output_tail && a.json.job.output_tail.includes('CYBERVPS_JOB_OK_77')) {
        attached = a.json.job;
        break;
      }
      await new Promise(r => setTimeout(r, 300));
    }
    assert(attached, 'Persistent job reattach must recover real stdout from Windows agent');
    console.log('    ✅ 4-Path Orchestrator, Failover & Persistent Idempotent Jobs verified.');

    // [5] Phase 13: Operating Mode Probe, Tamper Integrity & Managed Uninstall Authorization
    console.log('  [5] Verifying Phase 13 Resilience, Tamper Integrity & Managed Uninstall Authorization...');
    const resStatus = await httpReq(port, `/api/v1/resilience/${machineId}/status`, 'GET', null, authHdr);
    assert.strictEqual(resStatus.status, 200);
    assert(resStatus.json.resilience && resStatus.json.resilience.boot_mode, 'OperatingModeProbe must return real Windows boot_mode');

    const intRes = await httpReq(port, `/api/v1/resilience/${machineId}/verify-integrity`, 'POST', {}, authHdr);
    assert.strictEqual(intRes.status, 200);
    assert(intRes.json.agent_sha256 && intRes.json.canonical_script, 'TamperIntegrityProbe must compute canonical SHA-256');

    const badUninst = await httpReq(port, `/api/v1/resilience/${machineId}/uninstall`, 'POST', {
      confirm: true,
      uninstall_token: 'cvps_uninst_forged_token'
    }, authHdr);
    assert.strictEqual(badUninst.status, 403, 'Forged uninstall token must be rejected with 403');

    const tokRes = await httpReq(port, `/api/v1/resilience/${machineId}/uninstall-token`, 'POST', {}, authHdr);
    assert.strictEqual(tokRes.status, 200);
    assert(tokRes.json.uninstall_token && tokRes.json.uninstall_token.startsWith('cvps_uninst_'), 'Valid single-use uninstall token expected');

    const missingConfirm = await httpReq(port, `/api/v1/resilience/${machineId}/uninstall`, 'POST', {
      uninstall_token: tokRes.json.uninstall_token
    }, authHdr);
    assert.strictEqual(missingConfirm.status, 400, 'Uninstall without confirm:true must be rejected with 400');
    console.log('    ✅ Resilience, Tamper Integrity & Managed Uninstall Authorization verified.');

    // [6] Phase 14: Defender Hygiene & Signed Release Pipeline Gate
    console.log('  [6] Verifying Phase 14 Defender Hygiene & Signed Release Pipeline...');
    const setupCs = fs.readFileSync(path.join(ROOT, 'installers', 'windows', 'CyberVPS-Setup.cs'), 'utf8');
    assert(setupCs.includes('AssemblyCompany("CyberVPS Space Station Team")'), 'CyberVPS-Setup.cs must embed AssemblyCompany metadata');
    assert(!/PerformInstall[\s\S]{0,600}SetupShadowMirror\s*\(/.test(setupCs), 'PerformInstall must NOT call SetupShadowMirror');

    const ps1 = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
    assert(!ps1.includes('Add-MpPreference') && !ps1.includes('ExclusionPath'), 'install.ps1 must never touch Defender exclusions');
    assert(!ps1.includes('WScript.Shell'), 'install.ps1 must never generate VBS WScript.Shell droppers');

    const pyAgent = fs.readFileSync(path.join(ROOT, 'agent', 'universal-agent.py'), 'utf8');
    const fnStart = pyAgent.indexOf('def _reconcile_shadow_mirror(self):');
    assert(fnStart !== -1, '_reconcile_shadow_mirror helper must exist');
    const fnNext = pyAgent.indexOf('def ', fnStart + 40);
    const mirrorFnBody = pyAgent.slice(fnStart, fnNext !== -1 ? fnNext : fnStart + 3000);
    assert(!mirrorFnBody.includes('raw.githubusercontent.com'), '_reconcile_shadow_mirror must not perform covert background script downloads');

    const signScript = path.join(ROOT, 'installers', 'windows', 'sign-release.ps1');
    assert(fs.existsSync(signScript), 'sign-release.ps1 must exist');
    if (process.platform === 'win32') {
      let failedWhenUnsigned = false;
      try {
        execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${signScript}" -RequireSigned`, { cwd: ROOT, stdio: 'pipe' });
      } catch (_) {
        failedWhenUnsigned = true;
      }
      assert(failedWhenUnsigned, 'sign-release.ps1 -RequireSigned must fail cleanly when signing certs/signtool are absent');
    }
    console.log('    ✅ Phase 14 metadata, Defender hygiene & -RequireSigned gate verified.');

    // [7] 5-in-1 Differentiators: Quality, Permissions + Privacy Notice, File Search/Queue, Hardware Deep, Copilot, Multi-PC Wall
    console.log('  [7] Verifying 5-in-1 Differentiators & UI view wiring...');
    const qHi = await httpReq(port, '/api/v1/desktop/quality-recommend', 'POST', { rtt_ms: 280, cpu_pct: 88, bandwidth_kbps: 1500 }, authHdr);
    assert.strictEqual(qHi.status, 200);
    assert.strictEqual(qHi.json.recommendation.preset, 'low_bandwidth_safe');

    const permFail = await httpReq(port, '/api/v1/desktop/permissions', 'POST', { machine_id: machineId, profile: 'full_admin', privacy_mode: true }, authHdr);
    assert.strictEqual(permFail.status, 400, 'Privacy mode without remote_consent_notice: true must fail');
    const permOk = await httpReq(port, '/api/v1/desktop/permissions', 'POST', { machine_id: machineId, profile: 'view_only', privacy_mode: true, remote_consent_notice: true }, authHdr);
    assert.strictEqual(permOk.status, 200);

    const badSearch = await httpReq(port, '/api/v1/files/search', 'POST', { machine_id: machineId, root_path: 'C:\\Windows\\System32', query: 'sam' }, authHdr);
    assert.strictEqual(badSearch.status, 400, 'Protected Windows paths must be rejected in file search');
    const goodSearch = await httpReq(port, '/api/v1/files/search', 'POST', { machine_id: machineId, root_path: path.join(ROOT, 'tests'), query: 'test-phase12' }, authHdr);
    assert.strictEqual(goodSearch.status, 200);
    assert(Array.isArray(goodSearch.json.matches) && goodSearch.json.matches.some(f => f.name.includes('test-phase12-14')), 'Real FileSearch must locate this test file');

    const enq = await httpReq(port, '/api/v1/files/transfers', 'POST', { action: 'enqueue', machine_id: machineId, direction: 'upload', source: 'a.bin', destination: 'b.bin', total_bytes: 1024 }, authHdr);
    assert.strictEqual(enq.status, 200);
    const tid = enq.json.transfer.id;
    const paused = await httpReq(port, '/api/v1/files/transfers', 'POST', { action: 'pause', transfer_id: tid }, authHdr);
    assert.strictEqual(paused.json.transfer.status, 'paused');
    const completed = await httpReq(port, '/api/v1/files/transfers', 'POST', { action: 'complete', transfer_id: tid }, authHdr);
    assert.strictEqual(completed.json.transfer.status, 'completed');

    const hwDeep = await httpReq(port, `/api/v1/hardware/${machineId}/deep`, 'GET', null, authHdr);
    assert.strictEqual(hwDeep.status, 200);
    assert(hwDeep.json.hardware_deep && hwDeep.json.hardware_deep.bios && hwDeep.json.hardware_deep.out_of_band, 'HardwareDeepProbe must return BIOS and honest OOB detection');

    const copilot = await httpReq(port, '/api/v1/copilot/diagnose', 'POST', { machine_id: machineId, prompt: 'Why is CPU and RAM high?' }, authHdr);
    assert.strictEqual(copilot.status, 200);
    assert.strictEqual(copilot.json.report.mode, 'read_only_diagnostic', 'AI Copilot must remain strictly read-only');
    assert.strictEqual(copilot.json.report.approval_required_for_changes, true, 'AI Copilot must require approval for changes');
    assert(Array.isArray(copilot.json.report.findings) && copilot.json.report.findings.length > 0);

    const wall = await httpReq(port, '/api/v1/fleet/wall', 'GET', null, authHdr);
    assert.strictEqual(wall.status, 200);
    assert(Array.isArray(wall.json.tiles) && wall.json.tiles.some(w => w.id === machineId));

    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    for (const vid of ['view-connectivity', 'view-resilience', 'view-copilot', 'view-wall', 'Cyber5in1Views']) {
      assert(html.includes(vid), `Dashboard index.html must include ${vid}`);
    }
    console.log('    ✅ All 5-in-1 Differentiators and Dashboard Views verified.');

    console.log('\n================================================================');
    console.log('🎉 PHASES 12-14 & 5-IN-1 REAL WINDOWS E2E SUITE PASSED');
    console.log('================================================================');
  } finally {
    try { if (agentProc && !agentProc.killed) agentProc.kill('SIGKILL'); } catch (_) {}
    try { if (serverProc && !serverProc.killed) serverProc.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Phases 12-14 suite failed:', err);
  process.exit(1);
});
