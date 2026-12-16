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
const path = require('path');
const { spawn } = require('child_process');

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
      { method: 'GET', path: '/api/v1/mesh/export/wg-config/node1' },
      { method: 'GET', path: '/api/v1/tree/multiverse' },
      { method: 'GET', path: '/api/v1/tree/leaves' },
      { method: 'GET', path: '/api/v1/tree/events' },
      { method: 'POST', path: '/api/v1/tree/cross-route', body: '{"target_system":"x","action":"ping"}' },
      { method: 'POST', path: '/api/v1/tree/gossip', body: '{"system_id":"x"}' }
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

    // 2. Simulated Cloudflare Quick Tunnel proxy headers from 127.0.0.1 MUST NOT bypass auth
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
    console.log(`  ✅ All ${proxiedRoutes.length} routes rejected unauthenticated Cloudflare-proxied requests with 401.`);

    // 3. Hardcoded default keys MUST be rejected when custom PAIRING_KEY is configured
    for (const leakedDefault of ['cybervps_pair_station_2026', 'test_pair_key_123', 'wrong_key_000']) {
      const res = await request(baseUrl, '/api/v1/vault/secrets', {
        headers: { 'X-CVPS-Pairing-Key': leakedDefault, ...proxyHeaders }
      });
      assert.strictEqual(res.statusCode, 401, `Default/invalid key '${leakedDefault}' must return 401`);
    }
    console.log('  ✅ Hardcoded fallback keys rejected with 401 when custom PAIRING_KEY is configured.');

    // 4. Pairing handshake -> session token -> authorized access succeeds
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

    const healthRes = await request(baseUrl, '/health', { headers: proxyHeaders });
    assert.strictEqual(healthRes.statusCode, 200, '/health must remain publicly reachable');
    console.log('  ✅ Valid pairing handshake session token & /health allowlist verified!');

    console.log('\n================================================================');
    console.log('🎉 ALL PHASE-0 FAIL-CLOSED AUTH REGRESSION TESTS PASSED!');
    console.log('================================================================\n');
  } finally {
    serverProcess.kill('SIGTERM');
  }
}

if (require.main === module) {
  runFailClosedAuthTests().catch(err => {
    console.error('❌ Fail-closed auth regression test failed:', err);
    process.exit(1);
  });
}

module.exports = { runFailClosedAuthTests };
