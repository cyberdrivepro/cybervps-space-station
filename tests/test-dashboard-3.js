/**
 * CYBERVPS 3.0 — DASHBOARD ARCHITECTURE, CAPABILITY ADAPTER & API VERIFICATION
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const crypto = require('crypto');
const { spawn } = require('child_process');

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

async function run() {
  console.log('================================================================');
  console.log('🧭 CYBERVPS 3.0 DASHBOARD & CROSS-PLATFORM UI VERIFICATION');
  console.log('================================================================');

  // [1] Execute capability-adapter.js in sandboxed VM to test Windows vs Linux normalization
  console.log('  [1] Testing Cross-Platform Capability Adapter (Windows vs Linux)...');
  const capCode = fs.readFileSync(path.join(ROOT, 'apps', 'dashboard', 'src', 'modules', 'capability-adapter.js'), 'utf8');
  const sandbox = { window: {}, Date, Number, Boolean, String, Object };
  vm.runInNewContext(capCode, sandbox);
  const { normalizeDevice } = sandbox.window.CyberCapabilities;

  const winNorm = normalizeDevice({
    id: 'win_01',
    hostname: 'WIN-SRV-01',
    os: 'Windows',
    os_full_version: 'Windows Server 2022',
    arch: 'x64',
    status: 'online',
    install_scope: 'admin',
    last_seen: new Date().toISOString(),
    telemetry: { cpu_percent: 24, memory_percent: 48 }
  });
  assert.strictEqual(winNorm.platform, 'windows');
  assert.strictEqual(winNorm.capabilities.registry, true, 'Windows must expose registry capability');
  assert.strictEqual(winNorm.install_scope, 'Administrator Managed');
  assert.strictEqual(winNorm.stale, false);

  const linNorm = normalizeDevice({
    id: 'lin_01',
    hostname: 'LINUX-01',
    os: 'Linux',
    os_full_version: 'Ubuntu 24.04 LTS',
    arch: 'x64',
    status: 'online',
    capabilities: { ssh: true, terminal: true, remote_desktop: false },
    last_seen: new Date(Date.now() - 180000).toISOString()
  });
  assert.strictEqual(linNorm.platform, 'linux');
  assert.strictEqual(linNorm.capabilities.registry, false, 'Linux must NEVER falsely advertise Windows Registry');
  assert.strictEqual(linNorm.capabilities.remote_desktop, false, 'Headless Linux must reflect remote_desktop: false');
  assert.strictEqual(linNorm.stale, true, 'Device unseen for >90s must be flagged stale');
  console.log('    ✅ Cross-Platform Capability Adapter verified.');

  // [2] Dashboard parity & Dashboard 3.0 DOM / Module presence
  console.log('  [2] Verifying Dashboard 3.0 shell, Ctrl+K palette & views in HTML...');
  const rootHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const appHtml = fs.readFileSync(path.join(ROOT, 'apps', 'dashboard', 'index.html'), 'utf8');
  assert.strictEqual(rootHtml, appHtml, 'Root index.html and apps/dashboard/index.html must be identical');
  for (const marker of [
    'window.CyberCapabilities',
    'window.CyberShell',
    'window.CyberDeviceWorkspace',
    'window.Cyber3Ops',
    'view-device-workspace',
    'view-jobs',
    'view-installer',
    'cvps-cmd-palette',
    'openCommandPalette',
    'density-compact'
  ]) {
    assert(rootHtml.includes(marker), `Compiled dashboard must contain ${marker}`);
  }
  console.log('    ✅ Dashboard 3.0 compiled artifacts verified.');

  // [3] Live Control Plane API integration for Windows + Linux Fleet Filtering & 3.0 Views
  console.log('  [3] Verifying live API integration for Fleet OS filter, Installer & Jobs Centers...');
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cvps_d3_'));
  const pairingKey = 'd3_pair_' + crypto.randomBytes(4).toString('hex');
  const enrollToken = 'd3_enr_' + crypto.randomBytes(4).toString('hex');
  const srv = spawn(process.execPath, [path.join(ROOT, 'services', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, PAIRING_KEY: pairingKey, ENROLLMENT_TOKEN: enrollToken, CYBERVPS_DISABLE_TUNNELS: '1' },
    stdio: 'ignore'
  });

  try {
    for (let i = 0; i < 40; i++) {
      const h = await httpReq(port, '/health').catch(() => null);
      if (h && h.status === 200) break;
      await new Promise(r => setTimeout(r, 250));
    }
    const authHdr = { Authorization: `Bearer ${pairingKey}` };

    // Enroll Windows & Linux devices via /api/v1/relay/event
    await httpReq(port, '/api/v1/relay/event', 'POST', {
      type: 'Auth',
      payload: { machine_id: 'd3_win_node', token: enrollToken, os: 'Windows', os_full_version: 'Windows 11 Pro', hostname: 'WIN-D3-01', agent_version: '2.3.0' }
    });
    await httpReq(port, '/api/v1/relay/event', 'POST', {
      type: 'Auth',
      payload: { machine_id: 'd3_lin_node', token: enrollToken, os: 'Linux', os_full_version: 'Debian 12', hostname: 'LIN-D3-01', agent_version: '2.3.0' }
    });

    const winFleet = await httpReq(port, '/api/v1/fleet/devices?os=Windows', 'GET', null, authHdr);
    assert.strictEqual(winFleet.status, 200);
    assert(winFleet.json.devices.some(d => d.id === 'd3_win_node'));
    assert(!winFleet.json.devices.some(d => d.id === 'd3_lin_node'), 'OS filter Windows must exclude Linux devices');

    const linFleet = await httpReq(port, '/api/v1/fleet/devices?os=Linux', 'GET', null, authHdr);
    assert.strictEqual(linFleet.status, 200);
    assert(linFleet.json.devices.some(d => d.id === 'd3_lin_node'));

    for (const ep of ['/api/v1/jobs', '/api/v1/installer/status', '/api/v1/installer/releases', '/api/v1/fleet/wall']) {
      assert.strictEqual((await httpReq(port, ep, 'GET')).status, 401, `${ep} must deny unauthenticated access`);
      assert.strictEqual((await httpReq(port, ep, 'GET', null, authHdr)).status, 200, `${ep} must return 200 to authorized admin`);
    }
    console.log('    ✅ Live Control Plane OS filtering, Auth & Dashboard 3.0 endpoints verified.');

    console.log('\n================================================================');
    console.log('🎉 CYBERVPS 3.0 DASHBOARD VERIFICATION SUITE PASSED');
    console.log('================================================================');
  } finally {
    try { if (!srv.killed) srv.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Dashboard 3.0 verification failed:', err);
  process.exit(1);
});
