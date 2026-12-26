/**
 * Phase 1 Verification: Windows Agent Core, Migrations, Command Signing & Replay Guard, Diagnostics Bundle
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const { WebSocket } = require('ws');
const { StorageManager } = require('../services/storage');
const { WindowsPlatformCore } = require('../services/core/windows-platform-core');

const PORT = parseInt(process.env.P1_TEST_PORT || '18096', 10);
const PAIRING_KEY = 'test_pair_key_123';
const ENROLL_TOKEN = process.env.ENROLLMENT_TOKEN || ('p1_tok_' + require('crypto').randomBytes(6).toString('hex'));

function httpReq(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const headers = { 'X-CVPS-Pairing-Key': PAIRING_KEY, ...(opts.headers || {}) };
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
    req.end();
  });
}

async function run() {
  console.log('\n🧪 Running Phase 1 Verification: Windows Agent Core, Migrations & Replay Guard...');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-p1-'));

  // 1. Verify Migration 004 applies cleanly via StorageManager
  const storage = await StorageManager.create({ dataDir: tmpData });
  assert(storage, 'StorageManager must initialize cleanly with migration 004');
  await storage.close();

  // 2. Verify WindowsPlatformCore command signing + nonce replay rejection
  const core = new WindowsPlatformCore({ db: { machines: new Map() }, getSecret: () => 'unit_secret' });
  const signed = core.signCommand({ type: 'DesktopStatus', payload: { request_id: 'r1' } });
  assert(signed.nonce && signed.issued_at && signed.hmac_sig, 'Signed command must contain nonce, issued_at, hmac_sig');
  assert.strictEqual(core.verifyNonceFreshness(signed.nonce, signed.issued_at).valid, true);
  assert.strictEqual(core.verifyNonceFreshness(signed.nonce, signed.issued_at).reason, 'replay_detected');

  // 3. Verify Python agent replay guard & diagnostics handler
  const pyCheck = `
import os, sys, json, time, uuid, platform, subprocess, signal, shutil, threading
with open(r"${path.join(__dirname, '../agent/universal-agent.py').replace(/\\/g, '\\\\')}", "r", encoding="utf-8") as f:
    src = f.read()
ns = {"__name__": "p1_test", "os": os, "sys": sys, "time": time, "json": json, "uuid": uuid, "platform": platform, "subprocess": subprocess, "signal": signal, "shutil": shutil, "threading": threading}
exec(compile(src, "universal-agent.py", "exec"), ns)
ag = object.__new__(ns["CyberVPSAgent"])
ag._seen_command_nonces = {}
ag._nonce_lock = threading.Lock()
ag.base_dir = r"${tmpData.replace(/\\/g, '\\\\')}"
ag.machine_id = "p1_win_1"
ag.version = "2.3.0"
cmd = {"type": "Ping", "nonce": "abc123nonce", "issued_at": int(time.time() * 1000)}
assert ag._verify_command_replay_guard(cmd) is True
assert ag._verify_command_replay_guard(cmd) is False, "Duplicate nonce must be rejected"
assert ag._verify_command_replay_guard({"type": "Ping", "nonce": "old1", "issued_at": int(time.time() * 1000) - 999999}) is False
events = []
ag.send_agent_event = lambda ev: events.append(ev)
ag.handle_agent_diagnostics_bundle({"request_id": "req_diag_1"})
assert events and events[0]["payload"]["success"] is True
assert "python_version" in events[0]["payload"]["result"]
print("PYTHON_P1_OK")
`;
  const pyOut = execFileSync('python', ['-c', pyCheck], { encoding: 'utf8' });
  assert(pyOut.includes('PYTHON_P1_OK'));

  // 4. Live Server HTTP + Signed WS Command + Diagnostics Bundle Endpoint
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

    const sawSigned = [];
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/v1/relay/connect`, { headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN } });
    await new Promise((resolve, reject) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'Auth', payload: { machine_id: 'p1_node', token: ENROLL_TOKEN, hostname: 'win11-host', os: 'Windows', arch: 'x64' } }));
        setTimeout(resolve, 200);
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.type === 'AgentDiagnosticsBundle') {
          sawSigned.push(m);
          ws.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: { request_id: m.payload.request_id, success: true, result: { os: 'Windows', windows: { ProductName: 'Windows 11 Pro', CurrentBuild: '26100' }, arch: 'AMD64' } }
          }));
        }
      });
      ws.on('error', reject);
    });

    const diag = await httpReq(`${baseUrl}/api/v1/agents/p1_node/diagnostics-bundle`);
    assert.strictEqual(diag.status, 200);
    assert.strictEqual(diag.json.agent_diagnostics.windows.ProductName, 'Windows 11 Pro');
    assert(sawSigned[0] && sawSigned[0].nonce && sawSigned[0].hmac_sig, 'Server commands must carry nonce + HMAC signature');

    console.log('✅ PHASE 1 VERIFIED (Migration 004, Replay Guard, Signed Commands, Diagnostics Bundle)');
  } finally {
    try { if (ws) ws.close(); } catch (_) {}
    try { proc.kill(); } catch (_) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Phase 1 test failed:', err);
  process.exit(1);
});
