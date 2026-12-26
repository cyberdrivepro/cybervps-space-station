/**
 * Cyber Control + VNC Unified Manager
 * Supports dual per-machine control modes:
 *  1) 'remote_api': Proxies any Cyber Control + VNC host (e.g. Tailscale / HTTPS control plane)
 *     including 40m session auth (/api/control/auth), stealth 404 / 429 propagation,
 *     WebSocket /websockify-admin & /websockify bridging, Range media streaming, and Buttons 01-09.
 *  2) 'agent': Native full-parity fallback & control for any enrolled Windows/Linux CyberVPS host
 *     (notes, 2GB streamed video/voice/cam vault, live Desktop GDI+/X11 screenshots, lock, shutdown, restart).
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const MAX_VIDEO_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB limit per spec
const MAX_MEDIA_BYTES = 250 * 1024 * 1024; // 250 MB for voice/cam/screenshot
const DEFAULT_TTL_SEC = 2400; // 40 minutes

const MEDIA_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/x-m4v'
};

function sanitizeMachineFolder(machineId) {
  return String(machineId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

function sanitizeFilename(rawName, fallbackPrefix, fallbackExt) {
  const base = path.basename(String(rawName || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (base && base !== '.' && base !== '..' && !base.startsWith('.')) {
    return base.slice(0, 128);
  }
  return `${fallbackPrefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${fallbackExt}`;
}

function guessExtFromContentType(ctype, fallbackExt) {
  const clean = String(ctype || '').split(';')[0].trim().toLowerCase();
  const map = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/bmp': '.bmp',
    'audio/ogg': '.ogg',
    'audio/webm': '.webm',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/mp4': '.m4a',
    'audio/mpeg': '.mp3',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'video/x-matroska': '.mkv',
    'video/x-m4v': '.m4v'
  };
  return map[clean] || fallbackExt;
}

class CyberControlManager {
  constructor(options = {}) {
    this.db = options.db;
    this.dataDir = options.dataDir || path.join(__dirname, '../../data');
    this.rootStoreDir = path.join(this.dataDir, 'cyber-control');
    this.sendAgentRequest = options.sendAgentRequest;
    this.findMachine = options.findMachine;
    this.vpnPool = options.vpnPool;
    this.savePersistentState = options.savePersistentState || (() => {});
    this.logAudit = options.logAudit || (() => {});
    // In-memory runtime sessions: machineId -> { token, scope, expiresAt, wsPath, next, baseUrl }
    this.sessions = new Map();
    // Single-use short-lived WS tokens: wsToken -> { machineId, viewOnly, expiresAt, user }
    this.wsTokens = new Map();
    // Per-machine local state tracking lock/vnc hints for agent mode
    this.agentRuntimeState = new Map();

    if (!this.db.cyberControlConfigs) {
      this.db.cyberControlConfigs = new Map();
    }
  }

  normalizeBaseUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    let u;
    try {
      u = new URL(trimmed);
    } catch (_) {
      throw Object.assign(new Error('Invalid Cyber Control Base URL'), { statusCode: 400 });
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw Object.assign(new Error('Cyber Control URL must use http:// or https://'), { statusCode: 400 });
    }
    return u.origin + (u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '');
  }

  resolveMachineRecord(machineId) {
    const m = (this.findMachine && this.findMachine(machineId)) || this.db.machines.get(machineId);
    const id = m ? m.id : String(machineId || '').trim();
    const cfg = this.db.cyberControlConfigs.get(id) || {};
    return { machine: m || null, machineId: id, cfg };
  }

  getConfig(machineId) {
    const { machine, machineId: resolvedId, cfg } = this.resolveMachineRecord(machineId);
    const baseUrl = cfg.base_url || (machine && machine.cyber_control_url) || '';
    const requestedMode = cfg.mode || 'auto';
    const effectiveMode = requestedMode === 'remote_api'
      ? (baseUrl ? 'remote_api' : 'agent')
      : (requestedMode === 'agent' ? 'agent' : (baseUrl ? 'remote_api' : 'agent'));
    const sess = this.getActiveSession(resolvedId);
    return {
      machine_id: resolvedId,
      mode: requestedMode,
      effective_mode: effectiveMode,
      base_url: baseUrl,
      interactive_port: cfg.interactive_port || 5901,
      view_only_port: cfg.view_only_port || 5900,
      has_agent: Boolean(machine),
      agent_status: machine ? machine.status : 'external',
      authenticated: effectiveMode === 'agent' ? true : Boolean(sess),
      expires_in: sess ? Math.max(0, Math.floor((sess.expiresAt - Date.now()) / 1000)) : 0
    };
  }

  setConfig(machineId, updates = {}) {
    const { machine, machineId: resolvedId, cfg } = this.resolveMachineRecord(machineId);
    if (!machine && !updates.base_url && !cfg.base_url) {
      throw Object.assign(new Error(`Machine '${machineId}' not found and no remote Cyber Control URL provided`), { statusCode: 404 });
    }
    const nextCfg = {
      machine_id: resolvedId,
      mode: ['auto', 'remote_api', 'agent'].includes(updates.mode) ? updates.mode : (cfg.mode || 'auto'),
      base_url: updates.base_url !== undefined ? this.normalizeBaseUrl(updates.base_url) : (cfg.base_url || ''),
      interactive_port: Number.isInteger(Number(updates.interactive_port)) && Number(updates.interactive_port) > 0
        ? Number(updates.interactive_port) : (cfg.interactive_port || 5901),
      view_only_port: Number.isInteger(Number(updates.view_only_port)) && Number(updates.view_only_port) > 0
        ? Number(updates.view_only_port) : (cfg.view_only_port || 5900),
      updated_at: new Date().toISOString()
    };
    this.db.cyberControlConfigs.set(resolvedId, nextCfg);
    // Clear cached upstream session if target base URL changed
    if (updates.base_url !== undefined && updates.base_url !== cfg.base_url) {
      this.sessions.delete(resolvedId);
    }
    this.savePersistentState();
    return this.getConfig(resolvedId);
  }

  getActiveSession(machineId) {
    const sess = this.sessions.get(machineId);
    if (!sess) return null;
    if (sess.expiresAt <= Date.now()) {
      this.sessions.delete(machineId);
      return null;
    }
    return sess;
  }

  requireRemoteSession(machineId) {
    const cfg = this.getConfig(machineId);
    if (!cfg.base_url) {
      throw Object.assign(new Error('Remote Cyber Control base URL is not configured for this machine'), { statusCode: 400 });
    }
    const sess = this.getActiveSession(cfg.machine_id);
    if (!sess) {
      throw Object.assign(new Error('Not Found: Remote Cyber Control session inactive or expired (authenticate with control code)'), { statusCode: 404, stealth404: true });
    }
    return { cfg, sess };
  }

  /**
   * Low-level upstream HTTP/HTTPS request helper for Cyber Control API.
   */
  _upstreamRequest(baseUrl, apiPath, options = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(baseUrl + apiPath);
      const client = target.protocol === 'https:' ? https : http;
      const headers = { ...(options.headers || {}) };
      if (options.token) {
        headers['Authorization'] = `Bearer ${options.token}`;
      }
      let bodyBuf = null;
      if (options.jsonBody !== undefined) {
        bodyBuf = Buffer.from(JSON.stringify(options.jsonBody), 'utf8');
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = bodyBuf.length;
      } else if (Buffer.isBuffer(options.bodyBuffer)) {
        bodyBuf = options.bodyBuffer;
        headers['Content-Length'] = bodyBuf.length;
      }

      const req = client.request(target, {
        method: options.method || 'GET',
        headers,
        timeout: options.timeoutMs || 20000
      }, (upstreamRes) => {
        if (options.streamResponseTo) {
          resolve({ upstreamRes });
          return;
        }
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (c) => {
          total += c.length;
          if (total <= 16 * 1024 * 1024) chunks.push(c);
        });
        upstreamRes.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            statusCode: upstreamRes.statusCode || 502,
            headers: upstreamRes.headers,
            buffer: buf,
            text: buf.toString('utf8')
          });
        });
      });

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error('Upstream Cyber Control request timed out'), { statusCode: 504 }));
      });
      req.on('error', (err) => {
        reject(Object.assign(new Error(`Upstream Cyber Control unreachable: ${err.message}`), { statusCode: err.statusCode || 502 }));
      });

      if (options.streamBodyFrom) {
        let receivedBytes = 0;
        const maxBytes = options.maxBytes || MAX_VIDEO_UPLOAD_BYTES;
        options.streamBodyFrom.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            options.streamBodyFrom.destroy();
            req.destroy(Object.assign(new Error('Upload exceeds 2 GB size limit'), { statusCode: 413 }));
            return;
          }
          if (!req.write(chunk)) {
            options.streamBodyFrom.pause();
            req.once('drain', () => options.streamBodyFrom.resume());
          }
        });
        options.streamBodyFrom.on('end', () => req.end());
        options.streamBodyFrom.on('error', (e) => req.destroy(e));
      } else {
        if (bodyBuf) req.write(bodyBuf);
        req.end();
      }
    });
  }

  _parseUpstreamJson(resp) {
    try {
      return JSON.parse(resp.text || '{}');
    } catch (_) {
      return { raw: resp.text };
    }
  }

  _rewriteMediaUrls(machineId, payload) {
    const rewriteUrl = (raw) => {
      if (typeof raw !== 'string') return raw;
      const mFile = raw.match(/\/api\/vault\/file\/([^?#]+)/);
      if (mFile) return `/api/v1/cyber-control/${encodeURIComponent(machineId)}/media/file/${mFile[1]}`;
      const mVideo = raw.match(/\/api\/vault\/video\/([^?#]+)/);
      if (mVideo) return `/api/v1/cyber-control/${encodeURIComponent(machineId)}/media/video/${mVideo[1]}`;
      return raw;
    };
    const walk = (node) => {
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(node)) {
          if (k === 'url' || k === 'file_url' || k === 'video_url' || k === 'download_url' || k === 'stream_url' || k === 'frame_url') {
            out[k] = rewriteUrl(v);
            if (v !== out[k]) out['upstream_' + k] = v;
          } else {
            out[k] = walk(v);
          }
        }
        return out;
      }
      return node;
    };
    return walk(payload);
  }

  async authenticate(machineId, code, overrideBaseUrl) {
    if (overrideBaseUrl) {
      this.setConfig(machineId, { base_url: overrideBaseUrl, mode: 'remote_api' });
    }
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode !== 'remote_api') {
      return {
        ok: true,
        mode: 'agent',
        scope: 'control',
        expires_in: DEFAULT_TTL_SEC,
        ws_proxy_path: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify`
      };
    }
    if (!code || typeof code !== 'string') {
      throw Object.assign(new Error('Control code is required'), { statusCode: 400 });
    }
    const resp = await this._upstreamRequest(cfg.base_url, '/api/control/auth', {
      method: 'POST',
      jsonBody: { code }
    });
    const parsed = this._parseUpstreamJson(resp);
    if (resp.statusCode >= 400 || !parsed.ok || !parsed.token) {
      const err = new Error(parsed.error || parsed.message || `Control auth failed (${resp.statusCode})`);
      err.statusCode = resp.statusCode === 429 ? 429 : (resp.statusCode || 401);
      throw err;
    }
    const ttlSec = Number(parsed.expires_in) > 0 ? Number(parsed.expires_in) : DEFAULT_TTL_SEC;
    const expiresAt = Date.now() + ttlSec * 1000;
    this.sessions.set(cfg.machine_id, {
      token: parsed.token,
      scope: parsed.scope || 'control',
      next: parsed.next || '/vault/control',
      wsPath: parsed.ws || `/websockify-admin?token=${parsed.token}`,
      baseUrl: cfg.base_url,
      expiresAt
    });
    this.logAudit('cyber_control_auth', 'admin', cfg.machine_id, `Authenticated Cyber Control session (${ttlSec}s)`);
    return {
      ok: true,
      mode: 'remote_api',
      scope: parsed.scope || 'control',
      next: parsed.next || '/vault/control',
      expires_in: ttlSec,
      ws_proxy_path: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify`,
      novnc_upstream_origin: cfg.base_url
    };
  }

  async extendSession(machineId) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode !== 'remote_api') {
      return { ok: true, mode: 'agent', expires_in: DEFAULT_TTL_SEC };
    }
    const { sess } = this.requireRemoteSession(cfg.machine_id);
    const resp = await this._upstreamRequest(cfg.base_url, '/api/vault/extend', {
      method: 'POST',
      token: sess.token
    });
    const parsed = this._parseUpstreamJson(resp);
    if (resp.statusCode >= 400) {
      throw Object.assign(new Error(parsed.error || `Extend failed (${resp.statusCode})`), { statusCode: resp.statusCode });
    }
    const ttlSec = Number(parsed.expires_in) > 0 ? Number(parsed.expires_in) : DEFAULT_TTL_SEC;
    sess.expiresAt = Date.now() + ttlSec * 1000;
    return { ok: true, mode: 'remote_api', expires_in: ttlSec, ...parsed };
  }

  async logoutSession(machineId) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode !== 'remote_api') {
      return { ok: true, mode: 'agent', logged_out: true };
    }
    const sess = this.getActiveSession(cfg.machine_id);
    this.sessions.delete(cfg.machine_id);
    if (sess) {
      try {
        await this._upstreamRequest(cfg.base_url, '/api/control/logout', {
          method: 'POST',
          token: sess.token
        });
      } catch (_) {}
    }
    this.logAudit('cyber_control_logout', 'admin', cfg.machine_id, 'Revoked remote Cyber Control session token');
    return { ok: true, mode: 'remote_api', logged_out: true };
  }

  mintWsToken(machineId, opts = {}) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode === 'remote_api') {
      this.requireRemoteSession(cfg.machine_id);
    }
    const wsToken = 'cvnc_' + crypto.randomBytes(24).toString('hex');
    this.wsTokens.set(wsToken, {
      machineId: cfg.machine_id,
      viewOnly: Boolean(opts.view_only),
      user: opts.user || 'admin',
      expiresAt: Date.now() + 60000
    });
    // Prune stale tokens lazily
    for (const [k, v] of this.wsTokens.entries()) {
      if (!v || v.expiresAt <= Date.now()) this.wsTokens.delete(k);
    }
    const viewQuery = opts.view_only ? '&view_only=1' : '';
    return {
      ok: true,
      ws_token: wsToken,
      expires_in: 60,
      ws_path: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify?ws_token=${encodeURIComponent(wsToken)}${viewQuery}`
    };
  }

  consumeWsToken(wsToken, machineId) {
    if (!wsToken) return { valid: false, status: 401, error: 'Missing ws_token' };
    const rec = this.wsTokens.get(wsToken);
    if (!rec) return { valid: false, status: 401, error: 'Invalid or already consumed ws_token' };
    this.wsTokens.delete(wsToken);
    if (rec.expiresAt <= Date.now()) {
      return { valid: false, status: 401, error: 'ws_token expired' };
    }
    const resolved = this.resolveMachineRecord(machineId).machineId;
    if (rec.machineId !== resolved) {
      return { valid: false, status: 403, error: 'ws_token does not match target machine' };
    }
    return { valid: true, ...rec };
  }

  // ---------------------------------------------------------------------------
  // Native Agent Storage Helpers (Notes + 2GB-safe Media Vault per machine)
  // ---------------------------------------------------------------------------
  _agentStoreDir(machineId) {
    const dir = path.join(this.rootStoreDir, sanitizeMachineFolder(machineId));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  _readAgentMeta(machineId) {
    const dir = this._agentStoreDir(machineId);
    const metaFile = path.join(dir, 'meta.json');
    if (fs.existsSync(metaFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        return {
          nextNoteId: parsed.nextNoteId || 1,
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          media: Array.isArray(parsed.media) ? parsed.media : [],
          screen_locked: Boolean(parsed.screen_locked)
        };
      } catch (_) {}
    }
    return { nextNoteId: 1, notes: [], media: [], screen_locked: false };
  }

  _writeAgentMeta(machineId, meta) {
    const dir = this._agentStoreDir(machineId);
    const metaFile = path.join(dir, 'meta.json');
    const tmp = `${metaFile}.tmp.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
    fs.renameSync(tmp, metaFile);
  }

  _saveAgentMediaStream(machineId, category, req, queryName, defaultPrefix, defaultExt, maxBytes) {
    return new Promise((resolve, reject) => {
      const dir = this._agentStoreDir(machineId);
      const extFromMime = guessExtFromContentType(req.headers['content-type'], defaultExt);
      const filename = sanitizeFilename(queryName, defaultPrefix, extFromMime);
      const absPath = path.join(dir, filename);
      const ws = fs.createWriteStream(absPath);
      let bytes = 0;
      let aborted = false;

      req.on('data', (chunk) => {
        if (aborted) return;
        bytes += chunk.length;
        if (bytes > maxBytes) {
          aborted = true;
          ws.destroy();
          try { if (fs.existsSync(absPath)) fs.unlinkSync(absPath); } catch (_) {}
          req.destroy();
          reject(Object.assign(new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`), { statusCode: 413 }));
          return;
        }
        if (!ws.write(chunk)) {
          req.pause();
          ws.once('drain', () => req.resume());
        }
      });

      req.on('end', () => {
        if (aborted) return;
        ws.end(() => {
          const meta = this._readAgentMeta(machineId);
          const ext = path.extname(filename).toLowerCase();
          const ctype = (req.headers['content-type'] || MEDIA_MIME_BY_EXT[ext] || 'application/octet-stream').split(';')[0].trim();
          const entry = {
            name: filename,
            category,
            size_bytes: bytes,
            content_type: ctype,
            created_at: new Date().toISOString(),
            url: category === 'video'
              ? `/api/v1/cyber-control/${encodeURIComponent(machineId)}/media/video/${encodeURIComponent(filename)}`
              : `/api/v1/cyber-control/${encodeURIComponent(machineId)}/media/file/${encodeURIComponent(filename)}`
          };
          meta.media = meta.media.filter(x => x.name !== filename);
          meta.media.unshift(entry);
          this._writeAgentMeta(machineId, meta);
          resolve(entry);
        });
      });

      req.on('error', (err) => {
        if (aborted) return;
        aborted = true;
        ws.destroy();
        try { if (fs.existsSync(absPath)) fs.unlinkSync(absPath); } catch (_) {}
        reject(err);
      });
    });
  }

  _deleteAgentMedia(machineId, category, filename) {
    const clean = sanitizeFilename(filename, category, '.bin');
    const dir = this._agentStoreDir(machineId);
    const absPath = path.join(dir, clean);
    const meta = this._readAgentMeta(machineId);
    const before = meta.media.length;
    meta.media = meta.media.filter(m => !(m.name === clean && (!category || m.category === category)));
    if (fs.existsSync(absPath)) {
      try { fs.unlinkSync(absPath); } catch (_) {}
    }
    this._writeAgentMeta(machineId, meta);
    return { ok: true, deleted: clean, removed: meta.media.length < before };
  }

  // ---------------------------------------------------------------------------
  // High-Level Operation Dispatcher (Remote API Proxy OR Agent Native Parity)
  // ---------------------------------------------------------------------------
  async proxyRemoteJson(machineId, upstreamPath, method = 'GET', jsonBody) {
    const { cfg, sess } = this.requireRemoteSession(machineId);
    const resp = await this._upstreamRequest(cfg.base_url, upstreamPath, {
      method,
      token: sess.token,
      jsonBody
    });
    if (resp.statusCode === 401 || resp.statusCode === 404) {
      if (resp.statusCode === 401) this.sessions.delete(cfg.machine_id);
      const err = new Error(`Upstream returned ${resp.statusCode}: ${resp.text}`);
      err.statusCode = resp.statusCode;
      throw err;
    }
    const parsed = this._parseUpstreamJson(resp);
    return {
      statusCode: resp.statusCode,
      data: this._rewriteMediaUrls(cfg.machine_id, { mode: 'remote_api', ...parsed })
    };
  }

  async getStatus(machineId) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode === 'remote_api') {
      const sess = this.getActiveSession(cfg.machine_id);
      if (!sess) {
        return {
          ok: true,
          mode: 'remote_api',
          authenticated: false,
          machine_id: cfg.machine_id,
          base_url: cfg.base_url,
          session_ttl: 0,
          vnc_running: false,
          screen_locked: false,
          telemetry: {}
        };
      }
      const { data } = await this.proxyRemoteJson(cfg.machine_id, '/api/control/status', 'GET');
      return {
        ...data,
        authenticated: true,
        session_ttl: Math.max(0, Math.floor((sess.expiresAt - Date.now()) / 1000)),
        machine_id: cfg.machine_id,
        base_url: cfg.base_url
      };
    }

    const { machine, machineId: resolvedId } = this.resolveMachineRecord(cfg.machine_id);
    let desktopInfo = null;
    if (machine && machine.status === 'online') {
      try {
        desktopInfo = await this.sendAgentRequest(resolvedId, 'DesktopStatus', {}, 6000);
      } catch (_) {}
    }
    const meta = this._readAgentMeta(resolvedId);
    const vncRunning = Boolean(desktopInfo && desktopInfo.vnc && desktopInfo.vnc.running);
    return {
      ok: true,
      mode: 'agent',
      authenticated: true,
      machine_id: resolvedId,
      hostname: (machine && machine.hostname) || resolvedId,
      os: (machine && machine.os) || 'Unknown',
      agent_status: machine ? machine.status : 'offline',
      vnc_running: vncRunning,
      vnc_port: (desktopInfo && desktopInfo.vnc && desktopInfo.vnc.port) || 5900,
      screen_locked: meta.screen_locked,
      telemetry: {
        cpu_pct: (machine && machine.telemetry && (machine.telemetry.cpu ?? machine.telemetry.cpu_pct)) || 0,
        ram_pct: (machine && machine.telemetry && (machine.telemetry.ram ?? machine.telemetry.ram_pct)) || 0,
        disk_pct: (machine && machine.telemetry && machine.telemetry.disk) || 0,
        ip: (machine && (machine.virtual_ip || machine.ip)) || ''
      },
      desktop: desktopInfo
    };
  }

  async getVncInfo(machineId) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode === 'remote_api') {
      const { data } = await this.proxyRemoteJson(cfg.machine_id, '/api/control/vnc', 'GET');
      return {
        ...data,
        proxy_ws_endpoint: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/vnc/ws-token`
      };
    }
    const status = await this.getStatus(cfg.machine_id);
    return {
      ok: true,
      mode: 'agent',
      machine_id: cfg.machine_id,
      vnc_running: status.vnc_running,
      ports: [cfg.view_only_port, cfg.interactive_port],
      interactive_port: cfg.interactive_port,
      view_only_port: cfg.view_only_port,
      ws_paths: {
        interactive: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify`,
        view_only: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify?view_only=1`
      },
      proxy_ws_endpoint: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/vnc/ws-token`
    };
  }

  async vncAction(machineId, action) {
    const cfg = this.getConfig(machineId);
    if (!['start', 'stop', 'restart'].includes(action)) {
      throw Object.assign(new Error('Invalid VNC action'), { statusCode: 400 });
    }
    if (cfg.effective_mode === 'remote_api') {
      const { data } = await this.proxyRemoteJson(cfg.machine_id, `/api/control/vnc/${action}`, 'POST');
      return data;
    }
    const rpcAction = action === 'start' ? 'enable_vnc' : 'service_action';
    const res = await this.sendAgentRequest(cfg.machine_id, 'DesktopAction', {
      action: rpcAction,
      protocol: 'vnc',
      params: { service_name: 'vnc', action }
    }, 15000);
    return { ok: true, mode: 'agent', action, result: res };
  }

  async handleRawFrame(machineId, res, saveToShot = false) {
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode === 'remote_api') {
      const { sess } = this.requireRemoteSession(cfg.machine_id);
      const upstreamPath = saveToShot ? '/api/control/screenshot' : '/api/control/live-cast/frame.png';
      const method = saveToShot ? 'POST' : 'GET';
      const { upstreamRes } = await this._upstreamRequest(cfg.base_url, upstreamPath, {
        method,
        token: sess.token,
        streamResponseTo: res
      });
      if (saveToShot) {
        // Remote POST /api/control/screenshot returns JSON metadata; stream that through
        const chunks = [];
        upstreamRes.on('data', c => chunks.push(c));
        upstreamRes.on('end', () => {
          const parsed = this._parseUpstreamJson({ text: Buffer.concat(chunks).toString('utf8') });
          res.writeHead(upstreamRes.statusCode || 200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(this._rewriteMediaUrls(cfg.machine_id, { mode: 'remote_api', ...parsed })));
        });
        return;
      }
      res.writeHead(upstreamRes.statusCode || 200, {
        'Content-Type': upstreamRes.headers['content-type'] || 'image/png',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      });
      upstreamRes.pipe(res);
      return;
    }

    // Native agent mode: capture desktop frame over Agent WS RPC
    const capture = await this.sendAgentRequest(cfg.machine_id, 'CaptureScreenshot', { quality: 85 }, 15000);
    if (!capture || !capture.data) {
      throw Object.assign(new Error((capture && capture.error) || 'Failed to capture desktop frame from agent'), { statusCode: 502 });
    }
    const imgBuf = Buffer.from(capture.data, 'base64');
    const ext = capture.format === 'png' ? '.png' : (capture.format === 'bmp' ? '.bmp' : '.jpg');
    const ctype = MEDIA_MIME_BY_EXT[ext] || 'image/jpeg';

    if (saveToShot) {
      const dir = this._agentStoreDir(cfg.machine_id);
      const filename = `screenshot_${Date.now()}${ext}`;
      fs.writeFileSync(path.join(dir, filename), imgBuf);
      const meta = this._readAgentMeta(cfg.machine_id);
      const entry = {
        name: filename,
        category: 'screenshot',
        size_bytes: imgBuf.length,
        content_type: ctype,
        created_at: new Date().toISOString(),
        url: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/media/file/${encodeURIComponent(filename)}`
      };
      meta.media.unshift(entry);
      this._writeAgentMeta(cfg.machine_id, meta);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: 'agent', saved: entry }));
      return;
    }

    res.writeHead(200, {
      'Content-Type': ctype,
      'Content-Length': imgBuf.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate'
    });
    res.end(imgBuf);
  }

  async streamMedia(machineId, kind, filename, req, res) {
    const cleanName = sanitizeFilename(filename, kind, '.bin');
    const cfg = this.getConfig(machineId);
    if (cfg.effective_mode === 'remote_api') {
      const { sess } = this.requireRemoteSession(cfg.machine_id);
      const headers = {};
      if (req.headers['range']) headers['Range'] = req.headers['range'];
      const { upstreamRes } = await this._upstreamRequest(cfg.base_url, `/api/vault/${kind === 'video' ? 'video' : 'file'}/${encodeURIComponent(cleanName)}`, {
        method: 'GET',
        token: sess.token,
        headers,
        streamResponseTo: res
      });
      const outHeaders = {
        'Content-Type': upstreamRes.headers['content-type'] || MEDIA_MIME_BY_EXT[path.extname(cleanName).toLowerCase()] || 'application/octet-stream'
      };
      if (upstreamRes.headers['content-length']) outHeaders['Content-Length'] = upstreamRes.headers['content-length'];
      if (upstreamRes.headers['content-range']) outHeaders['Content-Range'] = upstreamRes.headers['content-range'];
      if (upstreamRes.headers['accept-ranges']) outHeaders['Accept-Ranges'] = upstreamRes.headers['accept-ranges'];
      res.writeHead(upstreamRes.statusCode || 200, outHeaders);
      upstreamRes.pipe(res);
      return;
    }

    const absPath = path.join(this._agentStoreDir(cfg.machine_id), cleanName);
    if (!fs.existsSync(absPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Media file not found' }));
      return;
    }
    const stat = fs.statSync(absPath);
    const ext = path.extname(cleanName).toLowerCase();
    const ctype = MEDIA_MIME_BY_EXT[ext] || 'application/octet-stream';
    const range = req.headers['range'];
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': ctype
        });
        fs.createReadStream(absPath, { start, end }).pipe(res);
        return;
      }
    }
    res.writeHead(200, {
      'Content-Type': ctype,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes'
    });
    fs.createReadStream(absPath).pipe(res);
  }
}

module.exports = {
  CyberControlManager,
  MAX_VIDEO_UPLOAD_BYTES,
  MAX_MEDIA_BYTES,
  DEFAULT_TTL_SEC
};
