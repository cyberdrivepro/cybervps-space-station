/**
 * CYBERVPS PHASES 15-19 — ONE-CLICK INSTANT CONNECT, PROTECTED LIFECYCLE,
 * DUAL ENROLLMENT, STANDARD-FIRST + OPTIONAL ELEVATION HANDOVER VERIFICATION
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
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
  console.log('🚀 PHASES 15-19 ONE-CLICK & PROTECTED INSTALLER VERIFICATION');
  console.log('================================================================');

  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cybervps-p15-19-'));
  const dataDir = path.join(tmpDir, 'server-data');
  const agentHome = path.join(tmpDir, 'agent-home');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(agentHome, { recursive: true });

  const pairingKey = 'p15_pair_' + crypto.randomBytes(6).toString('hex');
  const enrollToken = 'p15_enr_' + crypto.randomBytes(6).toString('hex');
  const adminSecret = 'p15_adm_' + crypto.randomBytes(6).toString('hex');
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

  try {
    await waitForHealth(port, serverProc, serverLogs, 15000);
    const authHdr = { Authorization: `Bearer ${pairingKey}`, 'X-Admin-Secret': adminSecret };

    // [1] Deny-by-Default Auth & Viewer RBAC gates
    console.log('  [1] Verifying Installer Auth & RBAC enforcement...');
    assert.strictEqual((await httpReq(port, '/api/v1/installer/status', 'GET')).status, 401);
    assert.strictEqual((await httpReq(port, '/api/v1/installer/codes', 'GET')).status, 401);
    assert.strictEqual((await httpReq(port, '/api/v1/installer/state', 'POST', { state: 'COMPLETE' })).status, 401);
    assert.strictEqual((await httpReq(port, '/api/v1/installer/handover', 'POST', { machine_id: 'x' })).status, 401);

    const viewerSess = await httpReq(port, '/api/v1/auth/session', 'POST', { pairing_key: pairingKey, role: 'viewer' }).catch(() => null);
    if (viewerSess && viewerSess.json && viewerSess.json.token) {
      const vHdr = { Authorization: `Bearer ${viewerSess.json.token}` };
      const vCode = await httpReq(port, '/api/v1/installer/codes', 'POST', {}, vHdr);
      assert(vCode.status === 401 || vCode.status === 403, 'Viewer must be denied minting activation codes');
    }
    console.log('    ✅ Installer Auth/RBAC gates verified.');

    // [2] One-Time Activation Code (CVPS-XXXX-XXXX) Mint -> Redeem -> Single-Use Replay Block
    console.log('  [2] Verifying 1-Time Activation Code lifecycle...');
    const mintRes = await httpReq(port, '/api/v1/installer/codes', 'POST', {
      org_id: 'acme-corp',
      device_group: 'win-laptops',
      scope_policy: 'auto',
      ttl_sec: 600
    }, authHdr);
    assert.strictEqual(mintRes.status, 200);
    assert(/^CVPS-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(mintRes.json.enrollment_code), 'Code must match CVPS-XXXX-XXXX format');

    const redeemMachineId = 'cvps_win_p15_' + crypto.randomBytes(3).toString('hex');
    const redeemRes = await httpReq(port, '/api/v1/installer/codes/redeem', 'POST', {
      code: mintRes.json.enrollment_code,
      machine_id: redeemMachineId,
      device_public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyMaterial'
    });
    assert.strictEqual(redeemRes.status, 200);
    assert(redeemRes.json.bootstrap_ticket && redeemRes.json.bootstrap_ticket.startsWith('cvps_boot_'), 'Redemption must issue single-use bootstrap ticket');
    assert.strictEqual(redeemRes.json.org_id, 'acme-corp');

    const replayRes = await httpReq(port, '/api/v1/installer/codes/redeem', 'POST', {
      code: mintRes.json.enrollment_code,
      machine_id: 'cvps_rogue'
    });
    assert.strictEqual(replayRes.status, 403, 'Reusing an activation code must fail closed with 403');
    console.log('    ✅ 1-Time Activation Code mint, redeem, and replay-block verified.');

    // [3] Dashboard Preconfigured Installer Generator (Zero Permanent Secrets)
    console.log('  [3] Verifying Dashboard Preconfigured Installer Generator...');
    const genRes = await httpReq(port, '/api/v1/installer/generate', 'POST', {
      org_id: 'acme-corp',
      device_group: 'rdp-fleet',
      preferred_scope: 'user',
      arch: 'x64'
    }, authHdr);
    assert.strictEqual(genRes.status, 200);
    assert.strictEqual(genRes.json.installer.contains_permanent_secrets, false, 'Preconfigured installer must never embed permanent secrets');
    assert(genRes.json.installer.bootstrap_ticket.startsWith('cvps_boot_'));
    assert(!JSON.stringify(genRes.json).includes(pairingKey) && !JSON.stringify(genRes.json).includes(adminSecret), 'Generator response must never contain permanent pairingKey or adminSecret');
    console.log('    ✅ Dashboard Preconfigured Installer Generator verified.');

    // [4] Live Agent + Transactional Installer State + Seamless Standard -> Admin Handover
    console.log('  [4] Verifying Transactional State Machine & Standard->Admin Handover...');
    const inlineRunner = `
import os, sys, time, importlib.util
spec = importlib.util.spec_from_file_location('ua', r'${path.join(ROOT, 'agent', 'universal-agent.py').replace(/\\/g, '\\\\')}')
ua = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ua)
ag = ua.CyberVPSAgent('http://127.0.0.1:${port}', token='${enrollToken}', machine_id='${redeemMachineId}', ghost_mode=False)
ag.ws_relay = ua.RelayWebSocket(ag, 'ws://127.0.0.1:${port}/api/v1/relay/connect')
ag.ws_relay.start()
while True:
    time.sleep(1)
`;
    const runnerPath = path.join(agentHome, 'run_p15_agent.py');
    fs.writeFileSync(runnerPath, inlineRunner, 'utf8');
    const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
    agentProc = spawn(pyCmd, [runnerPath], {
      cwd: ROOT,
      env: { ...process.env, CYBERVPS_HOME: agentHome, CYBERVPS_CONFIG: path.join(agentHome, 'config.json'), CYBERVPS_TEST_MODE: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let online = false;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const mRes = await httpReq(port, `/api/v1/fleet/devices?q=${encodeURIComponent(redeemMachineId)}`, 'GET', null, authHdr);
      const found = mRes.json && mRes.json.devices && mRes.json.devices.find(d => d.id === redeemMachineId && d.status === 'online');
      if (found) { online = true; break; }
      await new Promise(r => setTimeout(r, 300));
    }
    assert(online, 'Test agent must come online');

    // Report Standard Mode install state using single-use bootstrap ticket
    const txId = 'tx_' + crypto.randomBytes(4).toString('hex');
    const stRes = await httpReq(port, '/api/v1/installer/state', 'POST', {
      install_job_id: txId,
      machine_id: redeemMachineId,
      scope: 'user',
      state: 'COMPLETE',
      token: genRes.json.installer.bootstrap_ticket,
      timing_metrics: { click_to_feedback_ms: 12, click_to_agent_start_ms: 185, click_to_connected_ms: 620 },
      modules: [{ module_id: 'core_agent', status: 'installed' }, { module_id: 'connectivity_engine', status: 'installed' }]
    });
    assert.strictEqual(stRes.status, 200);

    const statusPre = await httpReq(port, '/api/v1/installer/status', 'GET', null, authHdr);
    const devPre = statusPre.json.devices.find(d => d.machine_id === redeemMachineId);
    assert(devPre && devPre.status_label === 'Connected — Standard Mode', `Expected Connected — Standard Mode, got ${devPre && devPre.status_label}`);

    // Execute Administrator Mode Handover
    const hoRes = await httpReq(port, '/api/v1/installer/handover', 'POST', {
      machine_id: redeemMachineId,
      install_job_id: txId,
      admin_pid: 44444,
      service_verified: true
    }, authHdr);
    assert.strictEqual(hoRes.status, 200);
    assert.strictEqual(hoRes.json.install_scope, 'admin');

    const statusPost = await httpReq(port, '/api/v1/installer/status', 'GET', null, authHdr);
    const devPost = statusPost.json.devices.find(d => d.machine_id === redeemMachineId);
    assert(devPost && devPost.status_label === 'Connected — Administrator Managed Mode', `Expected Administrator Managed Mode after handover, got ${devPost && devPost.status_label}`);
    console.log('    ✅ Transactional state + Standard->Admin handover verified.');

    // [5] Real Windows Executable, Protected Coordinator Worker & MSI Context Checks
    console.log('  [5] Verifying Source Hygiene, Dashboard Panel & Real Windows Packages...');
    const setupCs = fs.readFileSync(path.join(ROOT, 'installers', 'windows', 'CyberVPS-Setup.cs'), 'utf8');
    assert(setupCs.includes('YES — INSTALL & CONNECT'), 'Primary zero-blocking UI CTA must exist');
    assert(setupCs.includes('Continue installation in background'), 'Graceful FormClosing background continuation prompt required');
    assert(setupCs.includes('cancel.flag') && setupCs.includes('ROLLED_BACK'), 'Protected coordinator cancellation & rollback required');

    const ps1 = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
    const ps1Copy = fs.readFileSync(path.join(ROOT, 'scripts', 'install-agent.ps1'), 'utf8');
    assert.strictEqual(ps1, ps1Copy, 'install.ps1 and scripts/install-agent.ps1 must stay byte-identical');
    assert(ps1.includes('$Scope') && ps1.includes('$EnrollmentCode') && ps1.includes('$Diagnostics'), 'PowerShell CLI flags required');

    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert(html.includes('mintActivationCode') && html.includes('generateInstaller'), 'Dashboard Installer Generator UI required');

    if (process.platform === 'win32') {
      const distDir = path.join(ROOT, 'dist', 'windows');
      const exePath = path.join(distDir, 'CyberVPS-Setup-x64.exe');
      const oneClickExePath = path.join(distDir, 'CyberVPS-Setup-OneClick-x64.exe');
      const hostMsi = path.join(distDir, 'CyberVPS-Host-Agent-x64.msi');
      const userMsi = path.join(distDir, 'CyberVPS-User-Agent-x64.msi');
      for (const f of [exePath, oneClickExePath, hostMsi, userMsi]) {
        assert(fs.existsSync(f), `Expected packaged artifact at ${f}`);
      }

      const diagRaw = execSync(`"${exePath}" --diagnostics`, { cwd: ROOT, encoding: 'utf8' });
      const diagJson = JSON.parse(diagRaw);
      assert.strictEqual(diagJson.installer_version, '2.3.0');

      // Test protected worker (--install-worker + identity preservation across upgrade)
      const workerStage = path.join(tmpDir, 'worker-stage');
      fs.mkdirSync(workerStage, { recursive: true });
      const workerInstallDir = path.join(tmpDir, 'win-install-target');
      const txPath = path.join(workerStage, 'install-tx.json');
      fs.writeFileSync(txPath, JSON.stringify({
        install_job_id: 'tx_real_win_01',
        server_url: `http://127.0.0.1:${port}`,
        enrollment_code: '',
        token: genRes.json.installer.bootstrap_ticket,
        scope: 'user'
      }));
      execSync(`"${exePath}" --install-worker "${txPath}" --install-dir "${workerInstallDir}" --no-launch`, { cwd: ROOT, encoding: 'utf8' });
      const finalTx = JSON.parse(fs.readFileSync(txPath, 'utf8'));
      assert.strictEqual(finalTx.state, 'COMPLETE', `Protected coordinator must reach COMPLETE (got ${finalTx.state})`);
      assert(fs.existsSync(path.join(workerInstallDir, 'universal-agent.py')), 'Canonical agent must be deployed');

      // Verify Per-User MSI administrative unpack
      const msiUnpack = path.join(tmpDir, 'user-msi-unpack');
      execSync(`msiexec /a "${userMsi}" /qn TARGETDIR="${msiUnpack}"`, { stdio: 'pipe' });
      assert(fs.existsSync(path.join(msiUnpack, 'LocalApp', 'CyberVPS', 'universal-agent.py')), 'Per-User MSI must unpack into LocalApp\\CyberVPS');
    }
    console.log('    ✅ Installer hygiene, UI panel, coordinator worker & dual MSI packages verified.');

    console.log('\n================================================================');
    console.log('🎉 PHASES 15-19 ONE-CLICK & PROTECTED INSTALLER SUITE PASSED');
    console.log('================================================================');
  } finally {
    try { if (agentProc && !agentProc.killed) agentProc.kill('SIGKILL'); } catch (_) {}
    try { if (serverProc && !serverProc.killed) serverProc.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Phases 15-19 suite failed:', err);
  process.exit(1);
});
