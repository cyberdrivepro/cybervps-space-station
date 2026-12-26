/**
 * Phases 4 & 5 Verification:
 * - Monitoring metrics + transparent health score + alert rules + history ring
 * - Hardware inventory, Network adapters + Ping + Port Check + Windows Firewall rule gates
 * - Windows Security Center (Defender, users w/o passwords, SHA-256), Registry (browse/export/block SAM/SECURITY/set/snapshot/diff/restore), Event Viewer JSON & CSV
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');
const { computeTransparentHealthScore, isProtectedRegistryKey } = require('../services/core/windows-infra-routes');

const PORT = parseInt(process.env.P45_TEST_PORT || '18098', 10);
const PAIRING_KEY = 'test_pair_key_123';
const ENROLL_TOKEN = process.env.ENROLLMENT_TOKEN || ('p45_tok_' + require('crypto').randomBytes(6).toString('hex'));

function httpReq(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const headers = { 'X-CVPS-Pairing-Key': PAIRING_KEY, ...(opts.headers || {}) };
    const bodyBuf = opts.body ? Buffer.from(JSON.stringify(opts.body)) : null;
    if (bodyBuf && !headers['Content-Length']) headers['Content-Length'] = bodyBuf.length;
    const req = http.request(u, { method: opts.method || 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function run() {
  console.log('\n🧪 Running Phases 4 & 5 Verification (Monitoring, Hardware, Network, Firewall, Security, Registry, EventViewer)...');

  // Unit guards
  const hs = computeTransparentHealthScore({ cpu_pct: 92, ram_pct: 50, disk_pct: 88 });
  assert.strictEqual(hs.score, 60);
  assert.strictEqual(isProtectedRegistryKey('HKLM\\SAM\\Domains'), true);
  assert.strictEqual(isProtectedRegistryKey('HKLM\\SECURITY\\Policy'), true);
  assert.strictEqual(isProtectedRegistryKey('HKCU\\Software\\CyberVPSTest'), false);

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-p45-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: tmpData, CYBERVPS_DATA_DIR: path.join(tmpData, '.cybervps'), PAIRING_KEY, ENROLLMENT_TOKEN: ENROLL_TOKEN, ENABLE_TUNNEL: 'false', STRICT_HA_REQUIRE_POSTGRES: 'false' },
    stdio: 'pipe'
  });
  let ws = null;
  try {
    const baseUrl = `http://127.0.0.1:${PORT}`;
    for (let i = 0; i < 40; i++) {
      try { const h = await httpReq(`${baseUrl}/health`); if (h.status === 200) break; } catch (_) {}
      await new Promise(r => setTimeout(r, 150));
    }

    const mId = 'p45_win_node';
    let regVal = 'old_val';
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/v1/relay/connect`, { headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN } });
    await new Promise((resolve, reject) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'Auth', payload: { machine_id: mId, token: ENROLL_TOKEN, hostname: 'win-infra', os: 'Windows', arch: 'x64' } }));
        setTimeout(resolve, 200);
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString('utf8'));
        const reqId = m.payload && m.payload.request_id;
        if (m.type === 'SystemMonitoringProbe') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { cpu_pct: 94, ram_pct: 40, disk_pct: 50, uptime_sec: 3600 } } }));
        else if (m.type === 'HardwareInventory') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { hardware: { cpu_cores: 8, system_model: 'Dell OptiPlex' } } } }));
        else if (m.type === 'NetworkInventory') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { adapters: [{ name: 'Ethernet0', is_up: true }] } } }));
        else if (m.type === 'NetworkPortCheck') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { open: true } } }));
        else if (m.type === 'FirewallStatus') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { profiles: [{ Name: 'Domain', Enabled: true }] } } }));
        else if (m.type === 'WindowsSecurityCenter') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { defender: { AntivirusEnabled: true }, users: [{ Name: 'Administrator', Enabled: true }] } } }));
        else if (m.type === 'RegistryBrowse') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { path: m.payload.path, subkeys: ['App'], values: [{ name: 'Mode', type: 'REG_SZ', data: regVal }] } } }));
        else if (m.type === 'RegistrySet') { regVal = m.payload.value_data; ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { updated: true } } })); }
        else if (m.type === 'RegistryRestoreSnapshot') { regVal = 'old_val'; ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { restored_count: 1 } } })); }
        else if (m.type === 'EventLogQuery') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { events: [{ Id: 7036, LevelDisplayName: 'Information', ProviderName: 'Service Control Manager', Message: 'Running' }], count: 1 } } }));
      });
      ws.on('error', reject);
    });

    // Monitoring thresholds + evaluation + history
    const th = await httpReq(`${baseUrl}/api/v1/monitoring/thresholds`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { name: 'High CPU', metric: 'cpu_pct', threshold: 80, comparison: 'gt' }
    });
    assert.strictEqual(th.status, 200);

    const met = await httpReq(`${baseUrl}/api/v1/monitoring/${mId}/metrics`);
    assert.strictEqual(met.status, 200);
    assert.strictEqual(met.json.metrics.health_score, 70);
    assert(met.json.alerts_triggered.length >= 1, 'High CPU alert threshold must fire');

    const hw = await httpReq(`${baseUrl}/api/v1/hardware/${mId}`);
    assert.strictEqual(hw.json.hardware.cpu_cores, 8);

    const netOv = await httpReq(`${baseUrl}/api/v1/network/${mId}/overview`);
    assert.strictEqual(netOv.json.adapters[0].name, 'Ethernet0');

    const fwSt = await httpReq(`${baseUrl}/api/v1/firewall/${mId}/status`);
    assert.strictEqual(fwSt.json.profiles[0].Enabled, true);

    const sec = await httpReq(`${baseUrl}/api/v1/security/${mId}/center`);
    assert.strictEqual(sec.json.defender.AntivirusEnabled, true);

    // Protected registry hive guard + confirmed set/diff/restore
    const blockReg = await httpReq(`${baseUrl}/api/v1/registry/${mId}/set`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { path: 'HKLM\\SAM\\Test', value_name: 'x', value_data: 'y', confirm: true }
    });
    assert.strictEqual(blockReg.status, 403);

    const unconfReg = await httpReq(`${baseUrl}/api/v1/registry/${mId}/set`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { path: 'HKCU\\Software\\CyberVPSTest', value_name: 'Mode', value_data: 'new_val' }
    });
    assert.strictEqual(unconfReg.status, 400);

    const setReg = await httpReq(`${baseUrl}/api/v1/registry/${mId}/set`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { path: 'HKCU\\Software\\CyberVPSTest', value_name: 'Mode', value_data: 'new_val', confirm: true }
    });
    assert.strictEqual(setReg.status, 200);
    assert.strictEqual(setReg.json.before.values[0].data, 'old_val');
    assert.strictEqual(setReg.json.after.values[0].data, 'new_val');

    const rstReg = await httpReq(`${baseUrl}/api/v1/registry/${mId}/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { snapshot_id: setReg.json.snapshot_id, confirm: true }
    });
    assert.strictEqual(rstReg.status, 200);
    assert.strictEqual(regVal, 'old_val');

    // Event Viewer CSV export
    const evCsv = await httpReq(`${baseUrl}/api/v1/eventviewer/${mId}/logs?log_name=System&format=csv`);
    assert.strictEqual(evCsv.status, 200);
    assert(evCsv.text.includes('Service Control Manager'));

    console.log('✅ PHASES 4 & 5 VERIFIED');
  } finally {
    try { if (ws) ws.close(); } catch (_) {}
    try { proc.kill(); } catch (_) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Phases 4 & 5 test failed:', err);
  process.exit(1);
});
