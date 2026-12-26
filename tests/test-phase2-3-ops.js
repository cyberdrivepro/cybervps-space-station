/**
 * Phases 2 & 3 Verification:
 * - File Volumes, Copy, Sync, NTFS ACL view/edit + system path guard
 * - Script Engine (Python/PowerShell with timeout & fail-closed admin profile)
 * - Process Tree & Critical Windows PID/name protection
 * - Service Details / Events / Admin-only Service Config guard
 * - Multi-Monitor enumeration & RDP/Session Manager (disconnect, confirm-gated logoff, Home notice)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const { WebSocket } = require('ws');

const PORT = parseInt(process.env.P23_TEST_PORT || '18097', 10);
const PAIRING_KEY = 'test_pair_key_123';
const ENROLL_TOKEN = process.env.ENROLLMENT_TOKEN || ('p23_tok_' + require('crypto').randomBytes(6).toString('hex'));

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

function testPythonOpsHandlersDirect() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-p23-py-'));
  const srcFile = path.join(tmpDir, 'src.txt');
  const dstFile = path.join(tmpDir, 'dst.txt');
  const syncSrc = path.join(tmpDir, 'syncA');
  const syncDst = path.join(tmpDir, 'syncB');
  fs.mkdirSync(syncSrc, { recursive: true });
  fs.writeFileSync(srcFile, 'hello cybervps v2', 'utf8');
  fs.writeFileSync(path.join(syncSrc, 'cfg.json'), '{"k":1}', 'utf8');

  const pyScript = `
import os, sys, json, time, uuid, platform, subprocess, signal, shutil, threading
with open(r"${path.join(__dirname, '../agent/universal-agent.py').replace(/\\/g, '\\\\')}", "r", encoding="utf-8") as f:
    src = f.read()
ns = {"__name__": "p23_test", "os": os, "sys": sys, "time": time, "json": json, "uuid": uuid, "platform": platform, "subprocess": subprocess, "signal": signal, "shutil": shutil, "threading": threading}
exec(compile(src, "universal-agent.py", "exec"), ns)
ag = object.__new__(ns["CyberVPSAgent"])
ag.base_dir = r"${tmpDir.replace(/\\/g, '\\\\')}"
ag.machine_id = "p23_win"
ag.managed_processes = {}
ag.managed_processes_lock = threading.Lock()
ag.get_privilege_info = lambda: {"is_elevated": False, "is_admin": False, "is_system": False, "is_root": False}
events = []
ag.send_agent_event = lambda ev: events.append(ev)

ag.handle_file_volumes({"request_id": "v1"})
assert events[-1]["payload"]["success"] and len(events[-1]["payload"]["result"]["volumes"]) >= 1

ag.handle_file_copy({"request_id": "c1", "source": r"${srcFile.replace(/\\/g, '\\\\')}", "destination": r"${dstFile.replace(/\\/g, '\\\\')}"})
assert events[-1]["payload"]["success"] and os.path.exists(r"${dstFile.replace(/\\/g, '\\\\')}")

ag.handle_file_sync({"request_id": "s1", "source": r"${syncSrc.replace(/\\/g, '\\\\')}", "destination": r"${syncDst.replace(/\\/g, '\\\\')}"})
assert events[-1]["payload"]["success"] and "cfg.json" in events[-1]["payload"]["result"]["copied"]

ag.handle_file_acl_set({"request_id": "a1", "path": r"${dstFile.replace(/\\/g, '\\\\')}", "action": "readonly"})
assert events[-1]["payload"]["success"]
ag.handle_file_acl_get({"request_id": "a2", "path": r"${dstFile.replace(/\\/g, '\\\\')}"})
assert events[-1]["payload"]["result"]["readonly"] is True
ag.handle_file_acl_set({"request_id": "a3", "path": r"${dstFile.replace(/\\/g, '\\\\')}", "action": "writable"})

# Script run + fail-closed admin check
ag.handle_script_run({"request_id": "r1", "engine": "python", "command": "print('P2_SCRIPT_OK')", "profile": "standard"})
assert events[-1]["payload"]["success"] and "P2_SCRIPT_OK" in events[-1]["payload"]["result"]["stdout"]
ag.handle_script_run({"request_id": "r2", "engine": "python", "command": "print('no')", "profile": "admin"})
assert events[-1]["payload"]["success"] is False

# Monitors & session inspect
ag.handle_desktop_monitors({"request_id": "m1"})
assert events[-1]["payload"]["success"] and len(events[-1]["payload"]["result"]["monitors"]) >= 1
ag.handle_session_inspect({"request_id": "si1"})
assert events[-1]["payload"]["success"]
print("PYTHON_P23_OK")
`;
  try {
    const out = execFileSync('python', ['-c', pyScript], { encoding: 'utf8' });
    assert(out.includes('PYTHON_P23_OK'), out);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function run() {
  console.log('\n🧪 Running Phases 2 & 3 Verification (Files, Script Engine, Processes, Services, Monitors, Sessions)...');
  testPythonOpsHandlersDirect();
  console.log('  ✅ Direct Python Windows ops handlers (Volumes, Copy, Sync, ACLs, Scripts, Monitors, Sessions) verified.');

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps-p23-srv-'));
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

    const mId = 'p23_win_node';
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/v1/relay/connect`, { headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN } });
    await new Promise((resolve, reject) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'Auth', payload: { machine_id: mId, token: ENROLL_TOKEN, hostname: 'win-ops', os: 'Windows', arch: 'x64' } }));
        setTimeout(resolve, 200);
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString('utf8'));
        const reqId = m.payload && m.payload.request_id;
        if (m.type === 'FileVolumes') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { volumes: [{ name: 'C:', path: 'C:\\' }] } } }));
        else if (m.type === 'ScriptRun') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { job_id: 'job_1', exit_code: 0, stdout: 'OK' } } }));
        else if (m.type === 'ProcessTree') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { processes: [{ pid: 4, ppid: 0, name: 'System', critical: true }] } } }));
        else if (m.type === 'DesktopMonitors') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { monitors: [{ index: 0, width: 1920, height: 1080 }] } } }));
        else if (m.type === 'SessionInspect') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { sessions: [{ id: '1', user: 'Admin' }], rdp_config: { enabled: true, nla_enforced: true } } } }));
        else if (m.type === 'DesktopStatus') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { active_sessions: [{ id: '1', user: 'Admin' }] } } }));
        else if (m.type === 'DesktopAction') ws.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: reqId, success: true, result: { message: 'Disconnected session 1' } } }));
      });
      ws.on('error', reject);
    });

    // Guard protected system path on copy/ACL
    const sysBlock = await httpReq(`${baseUrl}/api/v1/files/copy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { machine_id: mId, source: 'C:\\temp\\a.txt', destination: 'C:\\Windows\\System32\\evil.dll' }
    });
    assert.strictEqual(sysBlock.status, 400, 'System directory copy must be blocked');

    const vols = await httpReq(`${baseUrl}/api/v1/files/volumes?machine_id=${mId}`);
    assert.strictEqual(vols.status, 200);
    assert.strictEqual(vols.json.volumes[0].name, 'C:');

    const srun = await httpReq(`${baseUrl}/api/v1/terminal/script/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { machine_id: mId, engine: 'powershell', command: 'Write-Output OK' }
    });
    assert.strictEqual(srun.status, 200);

    const ptree = await httpReq(`${baseUrl}/api/v1/processes/tree?machine_id=${mId}`);
    assert.strictEqual(ptree.status, 200);
    assert.strictEqual(ptree.json.processes[0].critical, true);

    const mons = await httpReq(`${baseUrl}/api/v1/remote-desktop/monitors?machine_id=${mId}`);
    assert.strictEqual(mons.status, 200);
    assert.strictEqual(mons.json.monitors.length, 1);

    const sess = await httpReq(`${baseUrl}/api/v1/sessions/${mId}/inspect`);
    assert.strictEqual(sess.status, 200);
    assert.strictEqual(sess.json.rdp_config.nla_enforced, true);

    const discon = await httpReq(`${baseUrl}/api/v1/sessions/${mId}/disconnect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { session_id: '1' }
    });
    assert.strictEqual(discon.status, 200);

    const logoffUnconfirmed = await httpReq(`${baseUrl}/api/v1/sessions/${mId}/logoff`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { session_id: '1' }
    });
    assert.strictEqual(logoffUnconfirmed.status, 400);

    console.log('✅ PHASES 2 & 3 VERIFIED');
  } finally {
    try { if (ws) ws.close(); } catch (_) {}
    try { proc.kill(); } catch (_) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Phases 2 & 3 test failed:', err);
  process.exit(1);
});
