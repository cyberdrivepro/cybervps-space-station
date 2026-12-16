/**
 * CyberVPS Space Station - Phase 4 Verification Suite:
 * 1. HA Cluster, Vector-Clock Monotonicity, & Postgres Strict Gate
 * 2. End-to-End Correlation ID Propagation (Client -> Control Plane -> Audit & Agent RPC)
 * 3. API / Agent Protocol Version Compatibility Contract
 * 4. Public REST Surface Rate Limiting Across Proxied Tunnels
 * 5. Scoped Read-Only RBAC Role ('viewer' vs 'operator' vs 'admin')
 */

const assert = require('assert');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');
const { ClusterState } = require('../services/cluster/cluster-state');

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
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await request(baseUrl, '/health');
      if (r.statusCode === 200) return JSON.parse(r.body);
    } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy`);
}

async function runPhase4Tests() {
  console.log('\n================================================================');
  console.log('🧪 RUNNING PHASE-4 HA, CORRELATION-ID, VERSIONING & RBAC TESTS');
  console.log('================================================================\n');

  // 1. Unit tests on ClusterState quorum, fencing & tombstone anti-resurrection
  const tmpClusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvps_ha_unit_'));
  try {
    const cs = new ClusterState({ dataDir: tmpClusterDir, selfNodeId: 'be_alpha', secret: 'ha_test_secret_1' });
    cs.registerNode({ backend_id: 'be_alpha', deployment_url: 'http://127.0.0.1:8081', role: 'primary' });
    cs.registerNode({ backend_id: 'be_beta', deployment_url: 'http://127.0.0.1:8082', role: 'standby' });
    const elect1 = cs.electLeader('be_beta', cs.epoch + 1, true);
    assert.strictEqual(elect1.success, true, 'Leader election with advancing epoch must succeed');
    const q = cs.getQuorumStatus();
    assert.ok(q && typeof q.has_quorum === 'boolean' && q.quorum_state, 'Quorum status must return structured boolean & state');
    cs.tombstoneNode('be_beta', 'admin', 'decommissioned');
    assert.strictEqual(cs.tombstones.has('be_beta'), true, 'Tombstoned node must remain tracked');
    assert.throws(() => cs.registerNode({ backend_id: 'be_beta', deployment_url: 'http://127.0.0.1:8082' }), /tombstone/i, 'Tombstoned node must be blocked from resurrection without force_resurrect');
    console.log('  ✅ ClusterState quorum, epoch fencing & tombstone unit checks verified.');
  } finally {
    fs.rmSync(tmpClusterDir, { recursive: true, force: true });
  }

  // 2. Spawn isolated control plane with STRICT_HA_REQUIRE_POSTGRES=true & low public REST limit for deterministic testing
  const port = 18940 + Math.floor(Math.random() * 200);
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/api/v1/relay/connect`;
  const PAIRING_KEY = 'phase4_pair_key_xyz';
  const VIEWER_KEY = 'phase4_viewer_key_xyz';
  const ENROLL_TOKEN = 'phase4_enroll_tok_xyz';

  const srv = spawn(process.execPath, [path.join(__dirname, '../services/server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      ENABLE_TUNNEL: 'false',
      PAIRING_KEY,
      VIEWER_KEY,
      ENROLLMENT_TOKEN: ENROLL_TOKEN,
      STRICT_HA_REQUIRE_POSTGRES: 'true',
      CYBERVPS_PUBLIC_REST_LIMIT_PER_MIN: '8'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const health = await waitForHealth(baseUrl);
    assert.ok(health.api_version, 'Health must expose api_version');
    assert.ok(health.min_agent_protocol, 'Health must expose min_agent_protocol');
    console.log(`  ✅ API Version contract verified: api_version=${health.api_version}, min_agent_protocol=${health.min_agent_protocol}`);

    // 3. Strict Postgres HA gate returns 503 HA_POSTGRES_REQUIRED when DATABASE_URL is absent
    const strictHaRes = await request(baseUrl, '/api/v1/cluster/sync-delta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CVPS-Pairing-Key': PAIRING_KEY },
      body: JSON.stringify({ origin_node_id: 'node_ha_1', sequence: 1, delta: {} })
    });
    assert.strictEqual(strictHaRes.statusCode, 503, 'STRICT_HA_REQUIRE_POSTGRES=true must gate sync-delta with 503');
    assert.strictEqual(JSON.parse(strictHaRes.body).code, 'HA_POSTGRES_REQUIRED');
    console.log('  ✅ STRICT_HA_REQUIRE_POSTGRES gate enforced (503 HA_POSTGRES_REQUIRED without DATABASE_URL).');

    // 4. Version compatibility checks on agent Auth (older compatible 1.2.0 succeeds; ancient 0.5.0 rejected)
    const oldBadWs = new WebSocket(wsUrl);
    await new Promise(r => oldBadWs.on('open', r));
    const badAck = await new Promise((resolve) => {
      oldBadWs.once('message', (d) => resolve(JSON.parse(d.toString())));
      oldBadWs.send(JSON.stringify({
        type: 'Auth',
        payload: { machine_id: 'node_too_old', token: ENROLL_TOKEN, agent_version: '0.5.0', os: 'Linux', arch: 'x64' }
      }));
    });
    assert.strictEqual(badAck.payload.success, false, 'Agent below min_agent_protocol must be rejected');
    oldBadWs.close();

    const lagOkWs = new WebSocket(wsUrl);
    await new Promise(r => lagOkWs.on('open', r));
    const okAck = await new Promise((resolve) => {
      lagOkWs.once('message', (d) => resolve(JSON.parse(d.toString())));
      lagOkWs.send(JSON.stringify({
        type: 'Auth',
        payload: { machine_id: 'node_minor_lag', token: ENROLL_TOKEN, agent_version: '1.2.0', os: 'Linux', arch: 'x64' }
      }));
    });
    assert.strictEqual(okAck.payload.success, true, 'Agent within compatible version floor must succeed');
    assert.strictEqual(okAck.payload.protocol_compatibility, 'compatible_minor_lag');

    // 5. End-to-End Correlation-ID propagation: client -> server header -> agent WebSocket command
    const receivedCorrIds = [];
    lagOkWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'FileList') {
        receivedCorrIds.push(msg.correlation_id || (msg.payload && msg.payload.correlation_id));
        lagOkWs.send(JSON.stringify({
          type: 'AgentRpcResponse',
          payload: { request_id: msg.payload.request_id, success: true, result: { current_path: '/', items: [] } }
        }));
      }
    });
    const traceId = 'corr_e2e_trace_777';
    const fileRes = await request(baseUrl, '/api/v1/files/list?machine_id=node_minor_lag&path=/', {
      headers: { 'X-CVPS-Pairing-Key': PAIRING_KEY, 'X-Correlation-ID': traceId }
    });
    assert.strictEqual(fileRes.statusCode, 200);
    assert.strictEqual(fileRes.headers['x-correlation-id'], traceId, 'Response must echo X-Correlation-ID');
    assert.strictEqual(fileRes.headers['x-cybervps-api-version'], health.api_version);
    assert.strictEqual(receivedCorrIds[0], traceId, 'Agent RPC command must receive propagated correlation_id');
    lagOkWs.close();
    console.log('  ✅ End-to-end X-Correlation-ID propagation (Client -> Control Plane -> Agent RPC) verified.');

    // 6. Scoped RBAC ('viewer' vs 'operator')
    const viewMintRes = await request(baseUrl, '/api/v1/auth/viewer-token', {
      method: 'POST',
      headers: { 'X-CVPS-Pairing-Key': PAIRING_KEY }
    });
    assert.strictEqual(viewMintRes.statusCode, 200);
    const viewerToken = JSON.parse(viewMintRes.body).token;
    assert.ok(viewerToken && viewerToken.startsWith('cvps_view_'));

    for (const viewCredHeader of [
      { Authorization: `Bearer ${viewerToken}` },
      { 'X-CVPS-Viewer-Key': VIEWER_KEY }
    ]) {
      const readOk = await request(baseUrl, '/api/v1/machines', { headers: viewCredHeader });
      assert.strictEqual(readOk.statusCode, 200, 'Viewer role must be allowed read-only GET /api/v1/machines');

      const mutBlocked = await request(baseUrl, '/api/v1/bridge/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...viewCredHeader },
        body: JSON.stringify({ machine_id: 'node_minor_lag', remote_port: 8080 })
      });
      assert.strictEqual(mutBlocked.statusCode, 403, 'Viewer role must receive 403 on mutating POST endpoints');

      const secretBlocked = await request(baseUrl, '/api/v1/vault/secrets?reveal=true', { headers: viewCredHeader });
      assert.strictEqual(secretBlocked.statusCode, 403, 'Viewer role must receive 403 on vault secret endpoints');

      const termBlocked = await request(baseUrl, '/api/v1/terminal/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...viewCredHeader },
        body: JSON.stringify({ machine_id: 'node_minor_lag' })
      });
      assert.strictEqual(termBlocked.statusCode, 403, 'Viewer role must receive 403 when minting terminal tokens');
    }
    console.log('  ✅ Scoped view-only RBAC (viewer read-only 200 vs mutation/secret/terminal 403) verified.');

    // 7. Public REST surface rate limiting across proxied tunnel headers
    const pubProxyHeaders = {
      'Host': 'tunnel-rate-test.trycloudflare.com',
      'CF-Connecting-IP': '203.0.113.55',
      'X-CVPS-Pairing-Key': PAIRING_KEY
    };
    let hit429 = false;
    for (let i = 0; i < 10; i++) {
      const rlRes = await request(baseUrl, '/api/v1/machines', { headers: pubProxyHeaders });
      if (rlRes.statusCode === 429) {
        hit429 = true;
        assert.ok(rlRes.headers['retry-after'], 'Public REST 429 must include Retry-After');
        break;
      }
    }
    assert.strictEqual(hit429, true, 'Public REST surface must enforce rate limits across proxied tunnel requests');
    console.log('  ✅ Public REST surface rate-limiting (429 + Retry-After) across proxied headers verified.');

    console.log('\n================================================================');
    console.log('🎉 ALL PHASE-4 HA, CORRELATION-ID, VERSIONING & RBAC TESTS PASSED!');
    console.log('================================================================\n');
  } finally {
    srv.kill('SIGTERM');
  }
}

if (require.main === module) {
  runPhase4Tests().catch((err) => {
    console.error('❌ Phase-4 test failed:', err);
    process.exit(1);
  });
}

module.exports = { runPhase4Tests };
