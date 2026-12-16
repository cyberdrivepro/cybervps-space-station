/**
 * CyberVPS Space Station - Phase 0 Fail-Closed Auth & Bypass Regression Suite
 * Asserts deny-by-default authentication across all sensitive endpoints:
 * 1. Direct loopback without token rejects Vault, Fleet RCE, Cron, DR, Security, Mesh Export & Tree routes (401)
 * 2. Cloudflare/proxy forwarded headers from 127.0.0.1 cannot bypass auth via loopback exemption (401)
 * 3. Hardcoded default pairing keys are rejected when a custom PAIRING_KEY is configured (401)
 * 4. Pairing session tokens (cvps_sess_*) and valid pairing key succeed (200)
 */

const assert = require('assert');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const TunnelManager = require('../services/tunnel-manager');

const PORT = 18099;
const CUSTOM_PAIRING_KEY = 'custom_prod_pair_key_xyz_99';
const CUSTOM_ADMIN_TOKEN = 'custom_admin_secret_xyz_99';

function request(baseUrl, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathname, baseUrl);
    const headers = { Connection: 'close', ...(options.headers || {}) };
    if (options.body && !headers['Content-Length']) {
      headers['Content-Length'] = Buffer.byteLength(options.body);
    }
    const req = http.request(u, {
      method: options.method || 'GET',
      agent: false,
      headers
    }, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function runFailClosedAuthTests() {
  console.log('\n================================================================');
  console.log('🔒 RUNNING PHASE-0 FAIL-CLOSED AUTH & BYPASS REGRESSION TESTS');
  console.log('================================================================\n');

  const baseUrl = `http://127.0.0.1:${PORT}`;
  const serverProcess = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ENABLE_TUNNEL: 'false',
      PAIRING_KEY: CUSTOM_PAIRING_KEY,
      CYBERVPS_ADMIN_TOKEN: CUSTOM_ADMIN_TOKEN,
      ENROLLMENT_TOKEN: 'enroll_phase0_test_99'
    },
    stdio: 'ignore'
  });

  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try {
        const h = await request(baseUrl, '/health');
        if (h.statusCode === 200) { ready = true; break; }
      } catch (_) {}
      await new Promise(r => setTimeout(r, 250));
    }
    assert.ok(ready, 'Test server must boot cleanly');

    // 1. Sensitive endpoints MUST return 401 WITHOUT a token even on direct 127.0.0.1 loopback
    const strictRoutes = [
      { method: 'GET', path: '/api/v1/vault/secrets' },
      { method: 'GET', path: '/api/v1/vault/secrets?reveal=true' },
      { method: 'POST', path: '/api/v1/vault/secrets', body: '{"key":"K","value":"V"}' },
      { method: 'DELETE', path: '/api/v1/vault/secrets', body: '{"key":"K"}' },
      { method: 'GET', path: '/api/v1/vault/totp/generate' },
      { method: 'POST', path: '/api/v1/vault/totp/verify', body: '{"token":"123456"}' },
      { method: 'GET', path: '/api/v1/vault/audit-hashes' },
      { method: 'POST', path: '/api/v1/vault/blackout/trigger' },
      { method: 'POST', path: '/api/v1/vault/blackout/recover' },
      { method: 'POST', path: '/api/v1/fleet/broadcast-exec', body: '{"command":"whoami"}' },
      { method: 'GET', path: '/api/v1/fleet/cron' },
      { method: 'POST', path: '/api/v1/fleet/cron/schedule', body: '{"name":"x","schedule":"* * * * *","command":"id"}' },
      { method: 'POST', path: '/api/v1/dr/snapshot', body: '{"label":"s"}' },
      { method: 'GET', path: '/api/v1/dr/snapshots' },
      { method: 'POST', path: '/api/v1/dr/restore', body: '{"snapshot_id":"x"}' },
      { method: 'POST', path: '/api/v1/security/blackout/activate', body: '{"machine_id":"m1"}' },
      { method: 'GET', path: '/api/v1/security/blackout/status' },
      { method: 'POST', path: '/api/v1/security/pillar/protect', body: '{"machine_id":"m1","path":"/tmp/x"}' },
      { method: 'GET', path: '/api/v1/security/pillar/files' },
      { method: 'GET', path: '/api/v1/mesh/export/wg-all' },
      { method: 'GET', path: '/api/v1/mesh/export/wg-config/node1' }
    ];

    for (const r of strictRoutes) {
      const res = await request(baseUrl, r.path, {
        method: r.method,
        headers: r.body ? { 'Content-Type': 'application/json' } : {},
        body: r.body
      });
      assert.strictEqual(res.statusCode, 401, `Expected 401 on unauthenticated ${r.method} ${r.path}, got ${res.statusCode}`);
    }
    console.log(`  ✅ All ${strictRoutes.length} strict sensitive endpoints returned 401 without a token (even on loopback).`);

    // 2. Zero loopback auto-admin AND Cloudflare Quick Tunnel proxy headers from 127.0.0.1 MUST NOT bypass auth
    const proxyHeaders = {
      'Host': 'exposed-station-test.trycloudflare.com',
      'CF-Connecting-IP': '198.51.100.42',
      'X-Forwarded-For': '198.51.100.42'
    };
    const proxiedRoutes = [
      ...strictRoutes,
      { method: 'GET', path: '/api/v1/machines' },
      { method: 'GET', path: '/api/v1/files/list?machine_id=x&path=/' },
      { method: 'GET', path: '/api/v1/files/download?machine_id=x&path=/etc/passwd' },
      { method: 'GET', path: '/api/v1/backends' },
      { method: 'GET', path: '/api/v1/registry/paths' },
      { method: 'GET', path: '/api/v1/doctor/run' },
      { method: 'POST', path: '/api/v1/doctor/remediate-all' },
      { method: 'GET', path: '/api/v1/cluster/topology/matrix' },
      { method: 'GET', path: '/api/v1/cluster/topology/graph' },
      { method: 'GET', path: '/api/v1/swarm/nodes' },
      { method: 'GET', path: '/api/v1/telemetry/stream' },
      { method: 'GET', path: '/api/v1/terminal/history?session_id=s1' },
      { method: 'POST', path: '/api/v1/tunnel/cloudflare/start', body: '{"port":8080}' },
      { method: 'GET', path: '/api/v1/remote-desktop/status?machine_id=x' },
      { method: 'GET', path: '/metrics' }
    ];

    for (const r of proxiedRoutes) {
      // Check plain loopback (no proxy headers, no credentials)
      const loopbackRes = await request(baseUrl, r.path, {
        method: r.method,
        headers: r.body ? { 'Content-Type': 'application/json' } : {},
        body: r.body
      });
      assert.strictEqual(loopbackRes.statusCode, 401, `Expected 401 on unauthenticated loopback ${r.method} ${r.path}, got ${loopbackRes.statusCode}`);

      // Check proxied headers
      const res = await request(baseUrl, r.path, {
        method: r.method,
        headers: {
          ...proxyHeaders,
          ...(r.body ? { 'Content-Type': 'application/json' } : {})
        },
        body: r.body
      });
      assert.strictEqual(res.statusCode, 401, `Expected 401 through Cloudflare/proxy headers on ${r.method} ${r.path}, got ${res.statusCode}`);
    }
    console.log(`  ✅ All ${proxiedRoutes.length} routes rejected both plain loopback AND Cloudflare-proxied unauthenticated requests with 401.`);

    // 3. Hardcoded default keys MUST be rejected when custom PAIRING_KEY is configured
    for (const leakedDefault of ['cybervps_pair_station_2026', 'test_pair_key_123', 'wrong_key_000']) {
      const res = await request(baseUrl, '/api/v1/vault/secrets', {
        headers: { 'X-CVPS-Pairing-Key': leakedDefault, ...proxyHeaders }
      });
      assert.strictEqual(res.statusCode, 401, `Default/invalid key '${leakedDefault}' must return 401`);
    }
    console.log('  ✅ Hardcoded fallback keys rejected with 401 when custom PAIRING_KEY is configured.');

    // 4. Pairing handshake -> session token -> authorized access succeeds; Multiverse Tree endpoints are gone (404)
    const pairRes = await request(baseUrl, '/api/v1/access/pairing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...proxyHeaders },
      body: JSON.stringify({ pairing_key: CUSTOM_PAIRING_KEY })
    });
    assert.strictEqual(pairRes.statusCode, 200, 'Valid pairing handshake must return 200');
    const pairData = JSON.parse(pairRes.body);
    assert.ok(pairData.session_token && pairData.session_token.startsWith('cvps_sess_'), 'Must return session token');

    const authVault = await request(baseUrl, '/api/v1/vault/secrets', {
      headers: { Authorization: `Bearer ${pairData.session_token}`, ...proxyHeaders }
    });
    assert.strictEqual(authVault.statusCode, 200, 'Valid pairing session token must authenticate /api/v1/vault/secrets');

    const removedTreeRes = await request(baseUrl, '/api/v1/tree/multiverse', {
      headers: { Authorization: `Bearer ${pairData.session_token}`, ...proxyHeaders }
    });
    assert.strictEqual(removedTreeRes.statusCode, 404, 'Removed /api/v1/tree/multiverse must return 404 when authenticated');

    const healthRes = await request(baseUrl, '/health', { headers: proxyHeaders });
    assert.strictEqual(healthRes.statusCode, 200, '/health must remain publicly reachable');
    console.log('  ✅ Valid pairing handshake, removed /api/v1/tree/* (404), & /health allowlist verified!');

    // 5. Rate limiting on auth/pairing/token-minter endpoints (5 tries/min per IP even from loopback -> 429)
    for (let i = 0; i < 6; i++) {
      const rlRes = await request(baseUrl, '/api/v1/apps/stream/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine_id: 'nonexistent', pairing_key: 'wrong_key' })
      });
      if (i < 5) {
        assert.notStrictEqual(rlRes.statusCode, 429, `Attempt ${i + 1}/5 should not be rate limited yet`);
      } else {
        assert.strictEqual(rlRes.statusCode, 429, '6th brute-force attempt within 60s must return 429 Too Many Requests');
        assert.ok(rlRes.headers['retry-after'], '429 response must include Retry-After header');
      }
    }
    console.log('  ✅ Auth/minter brute-force rate limiter verified (5 tries/min per IP -> 429 with Retry-After).');

    // 6. Pinned cloudflared SHA-256 verification refuses corrupted binary
    assert.ok(TunnelManager.CLOUDFLARED_VERSION, 'TunnelManager must pin CLOUDFLARED_VERSION');
    const tmpBin = path.join(os.tmpdir(), `fake_cf_${Date.now()}.bin`);
    fs.writeFileSync(tmpBin, 'corrupted_binary_content');
    const expectedHash = TunnelManager.CLOUDFLARED_ARTIFACTS[`${process.platform}-${os.arch()}`]?.sha256;
    if (expectedHash) {
      assert.strictEqual(TunnelManager.verifyFileSha256(tmpBin, expectedHash), false, 'Tampered cloudflared binary must fail SHA-256 check');
    }
    try { fs.unlinkSync(tmpBin); } catch (_) {}
    console.log(`  ✅ Pinned cloudflared v${TunnelManager.CLOUDFLARED_VERSION} SHA-256 rejection verified!`);
  } finally {
    serverProcess.kill('SIGTERM');
  }

  // 7. First-boot auto-generated 0600 pairing key when PAIRING_KEY & CVPS_PAIRING_KEY are unset
  const firstBootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps_firstboot_'));
  const keyFile = path.join(firstBootDir, '.pairing.key');
  const freshEnv = { ...process.env };
  delete freshEnv.PAIRING_KEY;
  delete freshEnv.CVPS_PAIRING_KEY;
  delete freshEnv.DEFAULT_PAIRING_KEY;
  const freshPort = 18993 + Math.floor(Math.random() * 500);
  const freshServer = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
    env: {
      ...freshEnv,
      PORT: String(freshPort),
      ENABLE_TUNNEL: 'false',
      CYBERVPS_DATA_DIR: firstBootDir,
      CYBERVPS_PAIRING_KEY_FILE: keyFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const freshBase = `http://127.0.0.1:${freshPort}`;
  try {
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const poll = async () => {
        try {
          const r = await request(freshBase, '/health');
          if (r.statusCode === 200) return resolve();
        } catch (_) {}
        if (Date.now() > deadline) return reject(new Error('Fresh boot test server timed out'));
        setTimeout(poll, 150);
      };
      poll();
    });

    assert.ok(fs.existsSync(keyFile), 'First-boot server must generate .pairing.key file when PAIRING_KEY is unset');
    const generatedKey = fs.readFileSync(keyFile, 'utf8').trim();
    assert.ok(generatedKey.startsWith('cvps_pair_') && generatedKey.length >= 30, 'Generated pairing key must be random cvps_pair_ token');
    if (process.platform !== 'win32') {
      const mode = fs.statSync(keyFile).mode & 0o777;
      assert.strictEqual(mode, 0o600, '.pairing.key must have 0600 permissions');
    }

    for (const hardcoded of ['cybervps_pair_station_2026', 'test_pair_key_123']) {
      const rej = await request(freshBase, '/api/v1/machines', {
        headers: { 'X-CVPS-Pairing-Key': hardcoded }
      });
      assert.strictEqual(rej.statusCode, 401, `Fresh boot with no PAIRING_KEY env must reject hardcoded '${hardcoded}'`);
    }

    const okRes = await request(freshBase, '/api/v1/machines', {
      headers: { 'X-CVPS-Pairing-Key': generatedKey }
    });
    assert.strictEqual(okRes.statusCode, 200, 'Generated 0600 pairing key file must authenticate successfully');
    console.log('  ✅ First-boot random 0600 key generation & hardcoded key rejection verified!');

    console.log('\n================================================================');
    console.log('🎉 ALL PHASE-0 & PHASE-1 FAIL-CLOSED SECURITY REGRESSION TESTS PASSED!');
    console.log('================================================================\n');
  } finally {
    freshServer.kill('SIGTERM');
    try { fs.rmSync(firstBootDir, { recursive: true, force: true }); } catch (_) {}
  }
}

if (require.main === module) {
  runFailClosedAuthTests().catch(err => {
    console.error('❌ Fail-closed auth regression test failed:', err);
    process.exit(1);
  });
}

module.exports = { runFailClosedAuthTests };
