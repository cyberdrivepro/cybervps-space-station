/**
 * CyberVPS Phase 12 — Universal Connectivity, SSH Center, Connection Orchestrator & Persistent Jobs
 */

const crypto = require('crypto');

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      raw += c.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function encryptSecretAtRest(plaintext, keyMaterial) {
  const key = crypto.createHash('sha256').update(String(keyMaterial || 'cybervps_local_seal')).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function sanitizeProfileOut(p) {
  if (!p) return null;
  const { encrypted_secret, encrypted_key, ...pub } = p;
  return { ...pub, has_credentials: Boolean(encrypted_key || encrypted_secret) };
}

function createConnectivityHandler(deps) {
  const { db, findMachine, sendAgentRequest, logAudit, savePersistentState, getSecret } = deps;

  if (!db.sshProfiles) db.sshProfiles = new Map();
  if (!db.sshKnownHosts) db.sshKnownHosts = new Map();
  if (!db.sshTunnels) db.sshTunnels = new Map();
  if (!db.persistentJobs) db.persistentJobs = new Map();
  if (!db.connectionRoutes) db.connectionRoutes = new Map();

  function requireMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  function buildFourPathMatrix(m) {
    const existing = db.connectionRoutes.get(m.id) || {};
    const wsOnline = m.status === 'online';
    const hasVpn = Boolean(m.virtual_ip);
    const backends = Array.from((db.backends && db.backends.values()) || []);
    const primaryUrl = (backends[0] && backends[0].url) || 'http://127.0.0.1:8080';
    const standbyBackend = backends.find(b => b.role !== 'primary') || null;
    const secondaryRelay = process.env.CYBERVPS_SECONDARY_RELAY || '';
    const backupCp = process.env.CYBERVPS_BACKUP_CONTROL_PLANE || (standbyBackend ? standbyBackend.url : '');

    const paths = [
      {
        route_id: 'path_1_direct_vpn',
        label: 'Path 01 · Direct / Private VPN',
        endpoint: hasVpn ? `${m.virtual_ip} (WireGuard/Tailscale)` : 'Not provisioned',
        priority: 1,
        healthy: Boolean(hasVpn && existing.path_1_direct_vpn?.healthy),
        latency_ms: existing.path_1_direct_vpn?.latency_ms ?? null,
        packet_loss_pct: existing.path_1_direct_vpn?.packet_loss_pct ?? (hasVpn ? 0 : 100)
      },
      {
        route_id: 'path_2_primary_relay',
        label: 'Path 02 · Primary Encrypted Relay',
        endpoint: primaryUrl,
        priority: 2,
        healthy: wsOnline,
        latency_ms: existing.path_2_primary_relay?.latency_ms ?? (wsOnline ? (m.telemetry?.latency_ms || 12) : null),
        packet_loss_pct: wsOnline ? 0 : 100
      },
      {
        route_id: 'path_3_secondary_relay',
        label: 'Path 03 · Secondary Independent Relay',
        endpoint: secondaryRelay || 'Not configured (CYBERVPS_SECONDARY_RELAY)',
        priority: 3,
        healthy: Boolean(secondaryRelay && existing.path_3_secondary_relay?.healthy),
        latency_ms: existing.path_3_secondary_relay?.latency_ms ?? null,
        packet_loss_pct: secondaryRelay ? (existing.path_3_secondary_relay?.packet_loss_pct ?? 0) : 100
      },
      {
        route_id: 'path_4_backup_control_plane',
        label: 'Path 04 · Backup Control Plane',
        endpoint: backupCp || 'Not configured (CYBERVPS_BACKUP_CONTROL_PLANE)',
        priority: 4,
        healthy: Boolean(backupCp && (existing.path_4_backup_control_plane?.healthy ?? (standbyBackend?.state === 'healthy'))),
        latency_ms: existing.path_4_backup_control_plane?.latency_ms ?? null,
        packet_loss_pct: backupCp ? 0 : 100
      }
    ];
    const active = (existing.forced_route_id && paths.find(p => p.route_id === existing.forced_route_id && p.healthy))
      || paths.find(p => p.healthy)
      || null;
    return {
      machine_id: m.id,
      active_route_id: active ? active.route_id : null,
      reconnect_count: existing.reconnect_count || 0,
      last_failover_at: existing.last_failover_at || null,
      paths
    };
  }

  return async function handleConnectivityHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // -----------------------------------------------------------------------
      // MODULE 1 & 3: UNIVERSAL PROTOCOL MATRIX, OPENSSH & WINRM
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/connectivity/') && pathname.endsWith('/protocols') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/connectivity/'.length, -'/protocols'.length));
        const m = requireMachine(mId);
        const probe = m.status === 'online'
          ? await sendAgentRequest(m.id, 'ProtocolMatrixProbe', {}, 12000).catch((e) => ({ error: e.message }))
          : { error: 'Agent offline' };
        sendJson(res, 200, { ok: true, machine_id: m.id, status: m.status, ...(probe || {}) });
        return true;
      }

      if (pathname.startsWith('/api/v1/openssh/') && pathname.endsWith('/status') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/openssh/'.length, -'/status'.length));
        const m = requireMachine(mId);
        const resSsh = await sendAgentRequest(m.id, 'WindowsRemoteMgmtProbe', { scope: 'openssh' }, 12000);
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(resSsh || {}) });
        return true;
      }

      if (pathname.startsWith('/api/v1/winrm/')) {
        const rest = pathname.slice('/api/v1/winrm/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          if (rest[1] === 'status' && method === 'GET') {
            const resWrm = await sendAgentRequest(m.id, 'WindowsRemoteMgmtProbe', { scope: 'winrm' }, 12000);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(resWrm || {}) });
            return true;
          }
          if (rest[1] === 'exec' && method === 'POST') {
            const body = await readJson(req);
            if (!body.command) throw Object.assign(new Error('command required'), { statusCode: 400 });
            const resExec = await sendAgentRequest(m.id, 'WinRmExec', {
              target: body.target || 'localhost',
              command: body.command,
              use_ssl: body.use_ssl !== false
            }, 25000);
            logAudit('winrm_exec', req.adminUser || 'admin', m.id, `Executed authorized WinRM script on ${body.target || 'localhost'}`);
            sendJson(res, 200, { ok: true, ...(resExec || {}) });
            return true;
          }
        }
      }

      // -----------------------------------------------------------------------
      // MODULE 4 & 8: 4-PATH CONNECTION ORCHESTRATOR, PROBE & FAILOVER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/connectivity/') && pathname.endsWith('/routes') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/connectivity/'.length, -'/routes'.length));
        const m = requireMachine(mId);
        sendJson(res, 200, { ok: true, ...buildFourPathMatrix(m) });
        return true;
      }

      if (pathname.startsWith('/api/v1/connectivity/') && pathname.endsWith('/failover') && method === 'POST') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/connectivity/'.length, -'/failover'.length));
        const m = requireMachine(mId);
        const body = await readJson(req);
        const mat = buildFourPathMatrix(m);
        const requestedId = String(body.target_route_id || '');
        const candidate = requestedId
          ? mat.paths.find(p => p.route_id === requestedId)
          : mat.paths.find(p => p.healthy && p.route_id !== mat.active_route_id) || mat.paths.find(p => p.healthy);
        if (!candidate || !candidate.healthy) {
          throw Object.assign(new Error(`No healthy fallback route available (${requestedId || 'auto'})`), { statusCode: 409 });
        }
        const entry = db.connectionRoutes.get(m.id) || {};
        entry.forced_route_id = candidate.route_id;
        entry.reconnect_count = (entry.reconnect_count || 0) + 1;
        entry.last_failover_at = new Date().toISOString();
        db.connectionRoutes.set(m.id, entry);
        if (savePersistentState) savePersistentState();
        logAudit('connectivity_failover', req.adminUser || 'admin', m.id, `Switched active route to ${candidate.route_id}`, 'warning');
        sendJson(res, 200, { ok: true, switched_to: candidate.route_id, ...buildFourPathMatrix(m) });
        return true;
      }

      if (pathname.startsWith('/api/v1/connectivity/') && pathname.endsWith('/diagnostics') && method === 'GET') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/connectivity/'.length, -'/diagnostics'.length));
        const m = requireMachine(mId);
        const agentDiag = m.status === 'online'
          ? await sendAgentRequest(m.id, 'NetworkConnectivityDiag', {}, 12000).catch(e => ({ error: e.message }))
          : { error: 'Agent offline; all primary relay channels unreachable' };
        sendJson(res, 200, { ok: true, orchestration: buildFourPathMatrix(m), host_diagnostics: agentDiag });
        return true;
      }

      // -----------------------------------------------------------------------
      // MODULE 2: ADVANCED SSH CENTER (PROFILES, KNOWN_HOSTS, DPAPI KEYS, SFTP/SCP/TUNNELS)
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/ssh/profiles' && method === 'GET') {
        const list = Array.from(db.sshProfiles.values()).map(sanitizeProfileOut);
        sendJson(res, 200, { ok: true, profiles: list });
        return true;
      }

      if (pathname === '/api/v1/ssh/profiles' && method === 'POST') {
        const body = await readJson(req);
        if (!body.name || !body.host) throw Object.assign(new Error('name and host are required'), { statusCode: 400 });
        const portNum = parseInt(body.port || '22', 10);
        if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) throw Object.assign(new Error('Invalid port'), { statusCode: 400 });
        const id = body.id || ('ssh_' + crypto.randomBytes(4).toString('hex'));
        const secretKey = (getSecret && getSecret()) || 'cybervps_ssh_seal';
        const fp = body.private_key
          ? ('SHA256:' + crypto.createHash('sha256').update(String(body.private_key)).digest('base64').replace(/=+$/, ''))
          : null;
        const prof = {
          id,
          machine_id: body.machine_id || null,
          name: String(body.name).slice(0, 120),
          host: String(body.host).trim().slice(0, 255),
          port: portNum,
          username: String(body.username || 'root').slice(0, 100),
          auth_type: body.private_key ? 'key' : 'password',
          key_fingerprint: fp,
          jump_host: body.jump_host ? String(body.jump_host).trim().slice(0, 255) : null,
          encrypted_key: body.private_key ? encryptSecretAtRest(body.private_key, secretKey) : null,
          encrypted_secret: body.password ? encryptSecretAtRest(body.password, secretKey) : null,
          created_at: new Date().toISOString()
        };
        db.sshProfiles.set(id, prof);
        if (savePersistentState) savePersistentState();
        logAudit('ssh_profile_saved', req.adminUser || 'admin', prof.machine_id || prof.host, `Saved SSH profile '${prof.name}' (${prof.username}@${prof.host}:${prof.port})`);
        sendJson(res, 200, { ok: true, profile: sanitizeProfileOut(prof) });
        return true;
      }

      if (pathname.startsWith('/api/v1/ssh/profiles/') && method === 'DELETE') {
        const id = decodeURIComponent(pathname.slice('/api/v1/ssh/profiles/'.length));
        if (!db.sshProfiles.has(id)) throw Object.assign(new Error('SSH profile not found'), { statusCode: 404 });
        db.sshProfiles.delete(id);
        if (savePersistentState) savePersistentState();
        sendJson(res, 200, { ok: true, deleted: id });
        return true;
      }

      if (pathname === '/api/v1/ssh/known-hosts' && method === 'GET') {
        sendJson(res, 200, { ok: true, known_hosts: Array.from(db.sshKnownHosts.values()) });
        return true;
      }

      if (pathname === '/api/v1/ssh/known-hosts/verify' && method === 'POST') {
        const body = await readJson(req);
        if (!body.host || !body.fingerprint_sha256) throw Object.assign(new Error('host and fingerprint_sha256 required'), { statusCode: 400 });
        const hostKeyId = `${String(body.host).trim()}:${parseInt(body.port || '22', 10)}`;
        const existing = db.sshKnownHosts.get(hostKeyId);
        if (existing && existing.fingerprint_sha256 !== body.fingerprint_sha256 && body.confirm_change !== true) {
          logAudit('ssh_host_key_mismatch', req.adminUser || 'admin', hostKeyId, `Blocked SSH host key mismatch for ${hostKeyId}`, 'critical');
          sendJson(res, 409, {
            ok: false,
            error: 'SSH HOST KEY CHANGED! Connection blocked until administrator explicitly confirms key rotation (confirm_change: true).',
            expected_fingerprint: existing.fingerprint_sha256,
            received_fingerprint: body.fingerprint_sha256
          });
          return true;
        }
        const now = new Date().toISOString();
        const rec = {
          id: hostKeyId,
          host: String(body.host).trim(),
          port: parseInt(body.port || '22', 10),
          algorithm: body.algorithm || 'ssh-ed25519',
          fingerprint_sha256: String(body.fingerprint_sha256),
          trusted: true,
          first_seen: existing ? existing.first_seen : now,
          last_verified: now
        };
        db.sshKnownHosts.set(hostKeyId, rec);
        if (savePersistentState) savePersistentState();
        sendJson(res, 200, { ok: true, status: existing ? 'verified' : 'pinned_tofu', known_host: rec });
        return true;
      }

      if (pathname === '/api/v1/ssh/host-key/probe' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        if (!body.host) throw Object.assign(new Error('host required'), { statusCode: 400 });
        const resProbe = await sendAgentRequest(m.id, 'SshClientAction', {
          action: 'host_key_probe',
          host: body.host,
          port: parseInt(body.port || '22', 10)
        }, 12000);
        sendJson(res, 200, { ok: true, ...(resProbe || {}) });
        return true;
      }

      if ((pathname === '/api/v1/ssh/execute' || pathname === '/api/v1/ssh/sftp') && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        const act = pathname.endsWith('/sftp') ? 'sftp_list' : 'exec';
        const prof = body.profile_id ? db.sshProfiles.get(body.profile_id) : null;
        const targetHost = (prof && prof.host) || body.host || '127.0.0.1';
        const targetPort = (prof && prof.port) || parseInt(body.port || '22', 10);
        const known = db.sshKnownHosts.get(`${targetHost}:${targetPort}`);
        if (body.require_known_host && !known) {
          throw Object.assign(new Error(`Host ${targetHost}:${targetPort} is not pinned in Known Hosts`), { statusCode: 409 });
        }
        const rpcRes = await sendAgentRequest(m.id, 'SshClientAction', {
          action: act,
          host: targetHost,
          port: targetPort,
          username: (prof && prof.username) || body.username || 'root',
          command: body.command || '',
          remote_path: body.remote_path || '.',
          jump_host: (prof && prof.jump_host) || body.jump_host || ''
        }, 20000);
        logAudit(`ssh_${act}`, req.adminUser || 'admin', m.id, `SSH ${act} -> ${targetHost}:${targetPort}`);
        sendJson(res, 200, { ok: true, ...(rpcRes || {}) });
        return true;
      }

      if (pathname === '/api/v1/ssh/tunnels' && (method === 'GET' || method === 'POST')) {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, tunnels: Array.from(db.sshTunnels.values()) });
          return true;
        }
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        const localPort = parseInt(body.local_port || '0', 10);
        const remotePort = parseInt(body.remote_port || '0', 10);
        if (!body.ssh_host || localPort < 1 || localPort > 65535 || remotePort < 1 || remotePort > 65535) {
          throw Object.assign(new Error('Valid ssh_host, local_port, and remote_port required'), { statusCode: 400 });
        }
        const tunnelId = 'sshtun_' + crypto.randomBytes(4).toString('hex');
        const mode = ['local', 'remote', 'socks'].includes(body.mode) ? body.mode : 'local';
        const rpcRes = await sendAgentRequest(m.id, 'SshClientAction', {
          action: 'tunnel_start',
          tunnel_id: tunnelId,
          mode,
          host: body.ssh_host,
          port: parseInt(body.ssh_port || '22', 10),
          username: body.username || 'root',
          local_port: localPort,
          remote_host: body.remote_host || '127.0.0.1',
          remote_port: remotePort
        }, 12000);
        const rec = { id: tunnelId, machine_id: m.id, mode, ssh_host: body.ssh_host, local_port: localPort, remote_port: remotePort, status: (rpcRes && rpcRes.status) || 'active', created_at: new Date().toISOString() };
        db.sshTunnels.set(tunnelId, rec);
        logAudit('ssh_tunnel_created', req.adminUser || 'admin', m.id, `SSH ${mode} tunnel ${localPort}->${remotePort}`);
        sendJson(res, 200, { ok: true, tunnel: rec, result: rpcRes });
        return true;
      }

      if (pathname.startsWith('/api/v1/ssh/tunnels/') && method === 'DELETE') {
        const tid = decodeURIComponent(pathname.slice('/api/v1/ssh/tunnels/'.length));
        const tun = db.sshTunnels.get(tid);
        if (!tun) throw Object.assign(new Error('SSH tunnel not found'), { statusCode: 404 });
        await sendAgentRequest(tun.machine_id, 'SshClientAction', { action: 'tunnel_stop', tunnel_id: tid }, 8000).catch(() => {});
        db.sshTunnels.delete(tid);
        sendJson(res, 200, { ok: true, deleted: tid });
        return true;
      }

      // -----------------------------------------------------------------------
      // MODULE 6: PERSISTENT, IDEMPOTENT BACKGROUND JOBS WITH EXPIRY & REATTACH
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/jobs' && method === 'GET') {
        const mFilter = parsedUrl.searchParams.get('machine_id');
        let jobs = Array.from(db.persistentJobs.values());
        if (mFilter) jobs = jobs.filter(j => j.machine_id === mFilter);
        sendJson(res, 200, { ok: true, jobs });
        return true;
      }

      if (pathname === '/api/v1/jobs' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        if (!body.command) throw Object.assign(new Error('command is required'), { statusCode: 400 });

        const idemKey = body.idempotency_key ? String(body.idempotency_key).trim() : null;
        if (idemKey) {
          for (const existing of db.persistentJobs.values()) {
            if (existing.idempotency_key === idemKey && existing.machine_id === m.id) {
              sendJson(res, 200, { ok: true, deduplicated: true, job: existing });
              return true;
            }
          }
        }

        const nowMs = Date.now();
        const ttlSec = Math.min(86400, Math.max(10, parseInt(body.ttl_sec || '300', 10) || 300));
        const expiresAtMs = body.expires_at ? Date.parse(body.expires_at) : (nowMs + ttlSec * 1000);
        const jobId = 'pjob_' + crypto.randomBytes(5).toString('hex');

        const rec = {
          id: jobId,
          machine_id: m.id,
          engine: String(body.engine || 'powershell'),
          command_preview: String(body.command).slice(0, 140),
          idempotency_key: idemKey,
          status: 'queued',
          agent_job_id: null,
          pid: null,
          expires_at: new Date(expiresAtMs).toISOString(),
          output_tail: '',
          exit_code: null,
          created_at: new Date(nowMs).toISOString(),
          updated_at: new Date(nowMs).toISOString()
        };

        if (expiresAtMs <= nowMs) {
          rec.status = 'expired';
          rec.output_tail = 'Command rejected prior to execution: expiry timestamp already passed.';
          db.persistentJobs.set(jobId, rec);
          if (savePersistentState) savePersistentState();
          sendJson(res, 410, { ok: false, error: 'Job expired prior to execution', job: rec });
          return true;
        }

        db.persistentJobs.set(jobId, rec);
        const rpcRes = await sendAgentRequest(m.id, 'ScriptRun', {
          engine: rec.engine,
          command: body.command,
          timeout_sec: Math.min(600, parseInt(body.timeout_sec || '120', 10) || 120),
          profile: body.profile === 'admin' ? 'admin' : 'standard',
          background: true
        }, 12000);

        rec.status = 'running';
        rec.agent_job_id = rpcRes && rpcRes.job_id ? rpcRes.job_id : null;
        rec.pid = rpcRes && rpcRes.pid ? rpcRes.pid : null;
        rec.updated_at = new Date().toISOString();
        if (savePersistentState) savePersistentState();
        logAudit('persistent_job_started', req.adminUser || 'admin', m.id, `Persistent job ${jobId} (agent=${rec.agent_job_id}, pid=${rec.pid})`);
        sendJson(res, 200, { ok: true, deduplicated: false, job: rec });
        return true;
      }

      if (pathname.startsWith('/api/v1/jobs/')) {
        const rest = pathname.slice('/api/v1/jobs/'.length).split('/').filter(Boolean);
        const jobId = decodeURIComponent(rest[0] || '');
        const sub = rest[1] || '';
        const job = db.persistentJobs.get(jobId);
        if (!job) throw Object.assign(new Error('Persistent job not found'), { statusCode: 404 });

        if ((sub === 'attach' || !sub) && method === 'GET') {
          if (job.agent_job_id) {
            const st = await sendAgentRequest(job.machine_id, 'ScriptStatus', { job_id: job.agent_job_id }, 8000).catch(() => null);
            if (st && st.job) {
              job.status = st.job.status || job.status;
              job.exit_code = st.job.exit_code !== undefined ? st.job.exit_code : job.exit_code;
              job.output_tail = [st.job.stdout || '', st.job.stderr || ''].filter(Boolean).join('\n').slice(-16384);
              job.updated_at = new Date().toISOString();
              if (savePersistentState) savePersistentState();
            }
          }
          sendJson(res, 200, { ok: true, job });
          return true;
        }

        if (sub === 'cancel' && method === 'POST') {
          if (job.agent_job_id) {
            await sendAgentRequest(job.machine_id, 'ScriptCancel', { job_id: job.agent_job_id }, 8000).catch(() => {});
          }
          job.status = 'cancelled';
          job.updated_at = new Date().toISOString();
          if (savePersistentState) savePersistentState();
          sendJson(res, 200, { ok: true, job });
          return true;
        }
      }

      return false;
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      return true;
    }
  };
}

module.exports = {
  createConnectivityHandler
};
