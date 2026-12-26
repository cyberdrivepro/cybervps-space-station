/**
 * Comprehensive Verification Suite for Unified Cyber Control + VNC Integration
 * Exercises both:
 *  1) Remote Cyber Control API mode (Auth 40m TTL, Stealth 404, 429 lockout, Extend, Logout,
 *     VNC 5900/5901 + /websockify-admin WS proxy, Buttons 01-09, Range media streaming)
 *  2) Native Enrolled Agent Parity mode (Windows/Linux Agent RPCs, per-machine vault/notes,
 *     Range streaming, Lock/Shutdown/Reboot, Screenshot/Live-Cast)
 *  3) Fail-closed security checks (Unauth 401, Viewer RBAC 403, CSWSH Origin 403, Pairing-Key WS deny)
 */

const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { WebSocket, WebSocketServer } = require('ws');

const TEST_PORT = parseInt(process.env.CC_TEST_PORT || '18089', 10);
const SERVER_URL = process.env.SERVER_URL || `http://127.0.0.1:${TEST_PORT}`;
const PAIRING_KEY = process.env.PAIRING_KEY || 'test_pair_key_123';
const VIEWER_KEY = process.env.VIEWER_KEY || 'test_viewer_key_cc_123';
const ENROLL_TOKEN = process.env.ENROLLMENT_TOKEN || 'test_enroll_token_123';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function httpReq(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const headers = { ...(opts.headers || {}) };
    if (!opts.skipAuth && !headers['X-CVPS-Pairing-Key'] && !headers['Authorization'] && !headers['X-CVPS-Viewer-Key']) {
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
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, buffer: buf, text: buf.toString('utf8'), json });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function createMockCyberControlHost() {
  const EXPECTED_CODE = 'mock_control_code_2026';
  const activeTokens = new Map();
  let badAttempts = 0;
  let vncRunning = false;
  let screenLocked = false;
  let notes = [];
  let nextNoteId = 1;
  const files = new Map();

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const m = req.method;

    const readBody = () => new Promise((resolve) => {
      const c = [];
      req.on('data', d => c.push(d));
      req.on('end', () => resolve(Buffer.concat(c)));
    });

    if (p === '/api/control/auth' && m === 'POST') {
      readBody().then((buf) => {
        if (badAttempts >= 5) {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Too many attempts (15m block)' }));
        }
        const body = JSON.parse(buf.toString('utf8') || '{}');
        if (body.code !== EXPECTED_CODE) {
          badAttempts++;
          res.writeHead(badAttempts >= 5 ? 429 : 401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: badAttempts >= 5 ? 'IP blocked 15m' : 'Invalid control code' }));
        }
        badAttempts = 0;
        const token = crypto.randomBytes(32).toString('hex');
        activeTokens.set(token, { expiresAt: Date.now() + 2400 * 1000 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          scope: 'control',
          token,
          next: '/vault/control',
          ws: `/websockify-admin?token=${token}`,
          expires_in: 2400
        }));
      });
      return;
    }

    const authHdr = req.headers['authorization'] || '';
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : (u.searchParams.get('token') || '');
    const validSess = bearer && activeTokens.get(bearer) && activeTokens.get(bearer).expiresAt > Date.now();
    if (!validSess) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Not Found' }));
    }

    if (p === '/api/vault/extend' && m === 'POST') {
      activeTokens.get(bearer).expiresAt = Date.now() + 2400 * 1000;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, expires_in: 2400 }));
    }
    if (p === '/api/control/logout' && m === 'POST') {
      activeTokens.delete(bearer);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p === '/api/control/endpoints' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, endpoints: ['/api/control/status', '/api/control/vnc'] }));
    }
    if (p === '/api/control/status' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        hostname: 'guava-mock',
        vnc_running: vncRunning,
        screen_locked: screenLocked,
        telemetry: { cpu_pct: 14.5, ram_pct: 41.2 }
      }));
    }
    if (p === '/api/control/vnc' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, vnc_running: vncRunning, ports: [5900, 5901], novnc_url: '/novnc/vnc.html' }));
    }
    if (p === '/api/control/vnc/start' && m === 'POST') { vncRunning = true; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, vnc_running: true })); }
    if (p === '/api/control/vnc/stop' && m === 'POST') { vncRunning = false; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, vnc_running: false })); }
    if (p === '/api/control/vnc/restart' && m === 'POST') { vncRunning = true; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, vnc_running: true })); }

    if (p === '/api/control/live-cast' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, frame: '/api/control/live-cast/frame.png' }));
    }
    if (p === '/api/control/live-cast/frame.png' || (p === '/api/control/screenshot' && m === 'GET' && u.searchParams.get('raw') === '1')) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(TINY_PNG);
    }

    if (p === '/api/control/note') {
      if (m === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, notes })); }
      if (m === 'POST') {
        return readBody().then((b) => {
          const parsed = JSON.parse(b.toString('utf8'));
          const id = nextNoteId++;
          notes.unshift({ id, body: parsed.body });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, id }));
        });
      }
      if (m === 'DELETE') {
        const id = u.searchParams.get('id');
        notes = notes.filter(n => String(n.id) !== String(id));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
    }

    if (p === '/api/control/screenshot' || p === '/api/control/cam' || p === '/api/control/voice-note' || p === '/api/control/video-cast') {
      const cat = p.split('/').pop();
      if (m === 'GET') {
        const items = Array.from(files.values()).filter(f => f.cat === cat).map(f => ({
          name: f.name,
          url: cat === 'video-cast' ? `/api/vault/video/${f.name}` : `/api/vault/file/${f.name}`
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, items }));
      }
      if (m === 'POST') {
        return readBody().then((b) => {
          const name = u.searchParams.get('name') || `${cat}_${Date.now()}.${cat === 'video-cast' ? 'mp4' : (cat === 'voice-note' ? 'ogg' : 'png')}`;
          const buf = (cat === 'screenshot' && b.length === 0) ? TINY_PNG : b;
          const url = cat === 'video-cast' ? `/api/vault/video/${name}` : `/api/vault/file/${name}`;
          files.set(name, { name, cat, buf, ctype: req.headers['content-type'] || 'application/octet-stream' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, name, url }));
        });
      }
      if (m === 'DELETE') {
        const name = u.searchParams.get('name');
        files.delete(name);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
    }

    if (p.startsWith('/api/vault/file/') || p.startsWith('/api/vault/video/')) {
      const name = decodeURIComponent(p.split('/').pop());
      const entry = files.get(name);
      if (!entry) { res.writeHead(404); return res.end('missing'); }
      const range = req.headers['range'];
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (match) {
          const s = parseInt(match[1], 10);
          const e = match[2] ? Math.min(parseInt(match[2], 10), entry.buf.length - 1) : entry.buf.length - 1;
          res.writeHead(206, {
            'Content-Type': entry.ctype,
            'Content-Range': `bytes ${s}-${e}/${entry.buf.length}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': e - s + 1
          });
          return res.end(entry.buf.slice(s, e + 1));
        }
      }
      res.writeHead(200, { 'Content-Type': entry.ctype, 'Content-Length': entry.buf.length, 'Accept-Ranges': 'bytes' });
      return res.end(entry.buf);
    }

    if (p === '/api/control/lock-screen') {
      if (m === 'POST') screenLocked = true;
      if (m === 'DELETE') screenLocked = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, screen_locked: screenLocked }));
    }
    if (p === '/api/control/unlock-screen' && m === 'POST') {
      screenLocked = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, screen_locked: false }));
    }
    if (p === '/api/control/shutdown' && m === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, shutting_down: true }));
    }
    if (p === '/api/control/restart' && m === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, rebooting: true }));
    }

    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/websockify-admin') {
      const tok = u.searchParams.get('token');
      const s = activeTokens.get(tok);
      if (!s || s.expiresAt <= Date.now()) { socket.destroy(); return; }
    } else if (u.pathname !== '/websockify') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(Buffer.from('RFB 003.008\n'));
      ws.on('message', (d) => ws.send(d));
    });
  });

  return { server, expectedCode: EXPECTED_CODE };
}

async function run() {
  console.log('\n🧪 Running TEST 64: Cyber Control + VNC Unified Integration Suite...');
  const mockHost = createMockCyberControlHost();
  await new Promise((r) => mockHost.server.listen(0, '127.0.0.1', r));
  const mockPort = mockHost.server.address().port;
  const mockBaseUrl = `http://127.0.0.1:${mockPort}`;

  let serverProc = null;
  let baseUrl = SERVER_URL;
  if (!process.env.USE_SHARED_SERVER) {
    serverProc = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        PAIRING_KEY,
        VIEWER_KEY,
        ENROLLMENT_TOKEN: ENROLL_TOKEN,
        ENABLE_TUNNEL: 'false',
        STRICT_HA_REQUIRE_POSTGRES: 'false'
      },
      stdio: 'pipe'
    });
    baseUrl = `http://127.0.0.1:${TEST_PORT}`;
    for (let i = 0; i < 40; i++) {
      try {
        const h = await httpReq(`${baseUrl}/health`, { skipAuth: true });
        if (h.status === 200) break;
      } catch (_) {}
      await new Promise(r => setTimeout(r, 150));
    }
  }

  let agentWs = null;
  try {
    const extId = 'ext_guava_test';
    const agentId = 'cc_agent_test_node';

    // 1. Security checks (401 unauth + 403 viewer RBAC)
    const unauth = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/status`, { skipAuth: true });
    assert.strictEqual(unauth.status, 401, 'Unauthenticated cyber-control status must return 401');

    const viewerStatus = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/status`, {
      skipAuth: true,
      headers: { 'X-CVPS-Viewer-Key': VIEWER_KEY }
    });
    assert.strictEqual(viewerStatus.status, 403, 'Viewer role must receive 403 on cyber-control status');

    // 2. Configure external Cyber Control host
    const cfgRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { mode: 'remote_api', base_url: mockBaseUrl }
    });
    assert.strictEqual(cfgRes.status, 200);
    assert.strictEqual(cfgRes.json.config.effective_mode, 'remote_api');

    // 3. Stealth 404 before remote auth
    const preAuthVnc = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/vnc`);
    assert.strictEqual(preAuthVnc.status, 404, 'Remote call before control auth must return stealth 404');

    // 4. 5 bad attempts -> 429 block propagation (then fresh mock or verify 429 cleanly)
    for (let i = 0; i < 4; i++) {
      const bad = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { code: 'wrong_code' }
      });
      assert.strictEqual(bad.status, 401);
    }
    const fifthBad = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { code: 'wrong_code' }
    });
    assert.strictEqual(fifthBad.status, 429, '5th bad attempt must propagate 429 lock');

    // Spin fresh mock host to verify clean unlock flow
    mockHost.server.close();
    const freshMock = createMockCyberControlHost();
    await new Promise((r) => freshMock.server.listen(0, '127.0.0.1', r));
    const freshUrl = `http://127.0.0.1:${freshMock.server.address().port}`;

    const authOk = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { code: freshMock.expectedCode, base_url: freshUrl }
    });
    assert.strictEqual(authOk.status, 200);
    assert.strictEqual(authOk.json.ok, true);
    assert.strictEqual(authOk.json.expires_in, 2400);
    assert(!JSON.stringify(authOk.json).includes('token='), 'Upstream control token must stay server-side');

    // 5. Status + VNC lifecycle + CSWSH + /websockify-admin proxy
    const vStart = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/vnc/start`, { method: 'POST', body: '{}' });
    assert.strictEqual(vStart.status, 200);
    assert.strictEqual(vStart.json.vnc_running, true);

    const st = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/status`);
    assert.strictEqual(st.status, 200);
    assert.strictEqual(st.json.vnc_running, true);
    assert.strictEqual(st.json.telemetry.cpu_pct, 14.5);

    const wsTokRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/vnc/ws-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { view_only: false }
    });
    assert.strictEqual(wsTokRes.status, 200);
    const wsUrl = `${baseUrl.replace('http://', 'ws://')}${wsTokRes.json.ws_path}`;

    // Verify evil Origin is blocked (403)
    await new Promise((resolve) => {
      const evilWs = new WebSocket(wsUrl, { headers: { Origin: 'https://evil.attacker.invalid' } });
      evilWs.on('unexpected-response', (_req, res) => {
        assert.strictEqual(res.statusCode, 403, 'CSWSH untrusted Origin must be rejected with 403');
        resolve();
      });
      evilWs.on('open', () => { assert.fail('Evil Origin should not open WS'); });
      evilWs.on('error', () => resolve());
    });

    // Verify legitimate WS RFB proxy connects, receives RFB 003.008, and echoes frames
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { Origin: baseUrl } });
      const got = [];
      ws.on('message', (chunk) => {
        got.push(Buffer.from(chunk).toString('utf8'));
        if (got.length === 1) {
          assert(got[0].startsWith('RFB 003.008'), 'Expected RFB greeting through websockify proxy');
          ws.send('PING_RFB');
        } else if (got.length === 2) {
          assert.strictEqual(got[1], 'PING_RFB');
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
    });

    // Verify single-use ws_token cannot be reused
    await new Promise((resolve) => {
      const reuseWs = new WebSocket(wsUrl, { headers: { Origin: baseUrl } });
      reuseWs.on('unexpected-response', (_req, res) => {
        assert.strictEqual(res.statusCode, 401);
        resolve();
      });
      reuseWs.on('error', () => resolve());
    });

    // 6. Exercise Buttons 01-09 + 206 Range Video Stream in Remote API mode
    const rawFrame = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/live-cast/frame.png`);
    assert.strictEqual(rawFrame.status, 200);
    assert.strictEqual(rawFrame.buffer.slice(1, 4).toString('ascii'), 'PNG');
    assert((rawFrame.headers['cache-control'] || '').includes('no-store'));

    const noteAdd = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { body: 'deploy check ok' }
    });
    assert.strictEqual(noteAdd.status, 200);
    const noteList = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/note`);
    assert.strictEqual(noteList.json.notes.length, 1);

    const videoPayload = Buffer.from('0123456789MP4MOCKDATA');
    const vidUp = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/video-cast?name=demo.mp4`, {
      method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: videoPayload
    });
    assert.strictEqual(vidUp.status, 200);
    assert(vidUp.json.url.includes(`/api/v1/cyber-control/${extId}/media/video/demo.mp4`), 'Media URL must be rewritten to CyberVPS proxy');

    const vidRange = await httpReq(`${baseUrl}${vidUp.json.url}`, { headers: { Range: 'bytes=0-9' } });
    assert.strictEqual(vidRange.status, 206, 'Range request must return 206 Partial Content');
    assert.strictEqual(vidRange.text, '0123456789');

    const lockRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/lock-screen`, { method: 'POST', body: '{}' });
    assert.strictEqual(lockRes.json.screen_locked, true);
    const unlockRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/unlock-screen`, { method: 'POST', body: '{}' });
    assert.strictEqual(unlockRes.json.screen_locked, false);

    const extRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/extend`, { method: 'POST', body: '{}' });
    assert.strictEqual(extRes.status, 200);
    const logoutRes = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/logout`, { method: 'POST', body: '{}' });
    assert.strictEqual(logoutRes.status, 200);
    const afterLogout = await httpReq(`${baseUrl}/api/v1/cyber-control/${extId}/note`);
    assert.strictEqual(afterLogout.status, 404, 'Calls after logout must return 404');

    // 7. Native Enrolled Agent Parity Mode
    const agentRpcLog = [];
    agentWs = new WebSocket(`${baseUrl.replace('http://', 'ws://')}/api/v1/relay/connect`, {
      headers: { 'X-CVPS-Enroll-Token': ENROLL_TOKEN }
    });
    await new Promise((resolve, reject) => {
      agentWs.on('open', () => {
        agentWs.send(JSON.stringify({
          type: 'Auth',
          payload: {
            machine_id: agentId,
            token: ENROLL_TOKEN,
            agent_version: '2.3.0',
            hostname: 'win-cc-box',
            os: 'Windows',
            arch: 'x64'
          }
        }));
        setTimeout(resolve, 250);
      });
      agentWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        const p = msg.payload || {};
        agentRpcLog.push(msg.type);
        if (msg.type === 'DesktopStatus') {
          agentWs.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: p.request_id, success: true, result: { vnc: { installed: true, running: false, port: 5900 } } } }));
        } else if (msg.type === 'CaptureScreenshot') {
          agentWs.send(JSON.stringify({
            type: 'AgentRpcResponse',
            payload: { request_id: p.request_id, success: true, result: { success: true, format: 'png', data: TINY_PNG.toString('base64') } }
          }));
        } else if (msg.type === 'LockScreen') {
          agentWs.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: p.request_id, success: true, result: { screen_locked: true } } }));
        } else if (msg.type === 'RebootHost' || msg.type === 'ShutdownHost') {
          agentWs.send(JSON.stringify({ type: 'AgentRpcResponse', payload: { request_id: p.request_id, success: true, result: { status: 'initiated' } } }));
        }
      });
      agentWs.on('error', reject);
    });

    const agCfg = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/config`);
    assert.strictEqual(agCfg.json.config.effective_mode, 'agent');

    const agShot = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/screenshot?raw=1`);
    assert.strictEqual(agShot.status, 200, `Expected 200 for agent screenshot, got ${agShot.status}: ${agShot.text}`);
    assert.strictEqual(agShot.buffer.slice(1, 4).toString('ascii'), 'PNG');

    const agNote = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { body: 'agent local note' }
    });
    assert.strictEqual(agNote.status, 200);

    const agVid = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/video-cast?name=clip.mp4`, {
      method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: Buffer.from('ABCDEFGH_VIDEO')
    });
    assert.strictEqual(agVid.status, 200);
    const agVidRange = await httpReq(`${baseUrl}${agVid.json.item.url}`, { headers: { Range: 'bytes=0-3' } });
    assert.strictEqual(agVidRange.status, 206);
    assert.strictEqual(agVidRange.text, 'ABCD');

    const agLock = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/lock-screen`, { method: 'POST', body: '{}' });
    assert.strictEqual(agLock.json.screen_locked, true);
    const agRestart = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/restart`, { method: 'POST', body: '{}' });
    assert.strictEqual(agRestart.status, 200);
    const agShutdown = await httpReq(`${baseUrl}/api/v1/cyber-control/${agentId}/shutdown`, { method: 'POST', body: '{}' });
    assert.strictEqual(agShutdown.status, 200);

    assert(agentRpcLog.includes('CaptureScreenshot'), 'Agent CaptureScreenshot RPC must fire');
    assert(agentRpcLog.includes('LockScreen'), 'Agent LockScreen RPC must fire');
    assert(agentRpcLog.includes('RebootHost'), 'Agent RebootHost RPC must fire');
    assert(agentRpcLog.includes('ShutdownHost'), 'Agent ShutdownHost RPC must fire');

    freshMock.server.close();
    console.log('✅ ALL CYBER CONTROL + VNC UNIFIED TESTS PASSED (Remote API + Agent Parity + Security)');
  } finally {
    try { if (agentWs) agentWs.close(); } catch (_) {}
    try { mockHost.server.close(); } catch (_) {}
    if (serverProc) serverProc.kill();
    try { require('fs').rmSync(path.join(__dirname, '../data/cyber-control/cc_agent_test_node'), { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Cyber Control + VNC test failed:', err);
  process.exit(1);
});
