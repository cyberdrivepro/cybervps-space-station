/**
 * Cyber Control + VNC HTTP & WebSocket Router
 * Handles /api/v1/cyber-control/:machineId/* REST endpoints and
 * /api/v1/cyber-control/:machineId/websockify WebSocket proxy upgrades.
 */

const crypto = require('crypto');
const { WebSocket } = require('ws');
const { MAX_VIDEO_UPLOAD_BYTES, MAX_MEDIA_BYTES } = require('./cyber-control-manager');

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function readRawBuffer(req, maxBytes = MAX_MEDIA_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Upload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function sendErr(res, err) {
  const status = err.statusCode || 500;
  sendJson(res, status, {
    ok: false,
    error: err.message || 'Internal Cyber Control error'
  });
}

function parseRoute(pathname) {
  const prefix = '/api/v1/cyber-control/';
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) return null;
  const machineId = decodeURIComponent(rest.slice(0, slashIdx));
  const subPath = rest.slice(slashIdx); // starts with '/'
  if (!machineId) return null;
  return { machineId, subPath };
}

function createCyberControlHandler(deps) {
  const { cyberControl, db, sendAgentRequest, logAudit } = deps;

  return async function handleCyberControlHttp(req, res, pathname, parsedUrl) {
    const route = parseRoute(pathname);
    if (!route) {
      sendJson(res, 404, { ok: false, error: 'Invalid Cyber Control route' });
      return true;
    }
    const { machineId, subPath } = route;
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // 0. Per-machine Config & Discovery
      if (subPath === '/config') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, config: cyberControl.getConfig(machineId) });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const updated = cyberControl.setConfig(machineId, body);
          logAudit('cyber_control_config', req.adminUser || 'admin', updated.machine_id, `Configured Cyber Control mode=${updated.mode} url=${updated.base_url || 'agent'}`);
          sendJson(res, 200, { ok: true, config: updated });
          return true;
        }
      }

      // 1. Auth / Extend / Logout
      if (subPath === '/auth' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await cyberControl.authenticate(machineId, body.code, body.base_url);
        sendJson(res, 200, result);
        return true;
      }

      if (subPath === '/extend' && method === 'POST') {
        const result = await cyberControl.extendSession(machineId);
        sendJson(res, 200, result);
        return true;
      }

      if (subPath === '/logout' && method === 'POST') {
        const result = await cyberControl.logoutSession(machineId);
        sendJson(res, 200, result);
        return true;
      }

      // Mint short-lived WS ticket for noVNC / websockify proxy
      if (subPath === '/vnc/ws-token' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = cyberControl.mintWsToken(machineId, {
          view_only: Boolean(body.view_only),
          user: req.adminUser || 'admin'
        });
        sendJson(res, 200, result);
        return true;
      }

      // Mint short-lived media ticket for HTML5 <video>/<audio> Range streaming
      if (subPath === '/media-ticket' && method === 'POST') {
        const resolved = cyberControl.resolveMachineRecord(machineId);
        const ticket = 'cvps_dl_' + crypto.randomBytes(18).toString('hex');
        if (db.downloadTickets) {
          db.downloadTickets.set(ticket, {
            ticket,
            machine_id: resolved.machineId,
            scope: 'cyber_control_media',
            user: req.adminUser || 'admin',
            created_at: Date.now(),
            expires_at: Date.now() + 10 * 60 * 1000
          });
        }
        sendJson(res, 200, { ok: true, ticket, expires_in: 600 });
        return true;
      }

      // Endpoints Catalog
      if (subPath === '/endpoints' && method === 'GET') {
        const cfg = cyberControl.getConfig(machineId);
        if (cfg.effective_mode === 'remote_api') {
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, '/api/control/endpoints', 'GET');
          sendJson(res, statusCode, data);
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          mode: 'agent',
          machine_id: cfg.machine_id,
          endpoints: [
            'GET /status', 'GET /vnc', 'POST /vnc/start', 'POST /vnc/stop', 'POST /vnc/restart',
            'GET|POST|DELETE /cam', 'GET|POST|DELETE /screenshot', 'GET /live-cast', 'GET /live-cast/frame.png',
            'GET|POST|DELETE /note', 'GET|POST|DELETE /voice-note', 'GET|POST|DELETE /video-cast',
            'GET|POST|DELETE /lock-screen', 'POST /unlock-screen', 'POST /shutdown', 'POST /restart'
          ]
        });
        return true;
      }

      // Overview Status
      if (subPath === '/status' && method === 'GET') {
        const status = await cyberControl.getStatus(machineId);
        sendJson(res, 200, status);
        return true;
      }

      // VNC Info & Service Lifecycle
      if (subPath === '/vnc' && method === 'GET') {
        const vnc = await cyberControl.getVncInfo(machineId);
        sendJson(res, 200, vnc);
        return true;
      }
      if ((subPath === '/vnc/start' || subPath === '/vnc/stop' || subPath === '/vnc/restart') && method === 'POST') {
        const act = subPath.split('/').pop();
        const result = await cyberControl.vncAction(machineId, act);
        logAudit(`cyber_control_vnc_${act}`, req.adminUser || 'admin', machineId, `VNC ${act}`);
        sendJson(res, 200, result);
        return true;
      }

      // 01 Cam
      if (subPath === '/cam') {
        const cfg = cyberControl.getConfig(machineId);
        const queryName = parsedUrl.searchParams.get('name') || '';
        const qSuffix = queryName ? `?name=${encodeURIComponent(queryName)}` : '';
        if (cfg.effective_mode === 'remote_api') {
          if (method === 'GET' || method === 'DELETE') {
            const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, `/api/control/cam${qSuffix}`, method);
            sendJson(res, statusCode, data);
            return true;
          }
          if (method === 'POST') {
            const { sess } = cyberControl.requireRemoteSession(cfg.machine_id);
            const buf = await readRawBuffer(req, MAX_MEDIA_BYTES);
            const ctype = req.headers['content-type'] || 'image/png';
            const resp = await cyberControl._upstreamRequest(cfg.base_url, `/api/control/cam${qSuffix}`, {
              method: 'POST',
              token: sess.token,
              headers: { 'Content-Type': ctype },
              bodyBuffer: buf
            });
            const parsed = cyberControl._parseUpstreamJson(resp);
            sendJson(res, resp.statusCode, cyberControl._rewriteMediaUrls(cfg.machine_id, { mode: 'remote_api', ...parsed }));
            return true;
          }
        } else {
          if (method === 'GET') {
            const meta = cyberControl._readAgentMeta(cfg.machine_id);
            sendJson(res, 200, { ok: true, mode: 'agent', items: meta.media.filter(m => m.category === 'cam') });
            return true;
          }
          if (method === 'POST') {
            const entry = await cyberControl._saveAgentMediaStream(cfg.machine_id, 'cam', req, queryName, 'cam', '.png', MAX_MEDIA_BYTES);
            sendJson(res, 200, { ok: true, mode: 'agent', item: entry });
            return true;
          }
          if (method === 'DELETE') {
            sendJson(res, 200, cyberControl._deleteAgentMedia(cfg.machine_id, 'cam', queryName));
            return true;
          }
        }
      }

      // 02 Screenshot
      if (subPath === '/screenshot') {
        const cfg = cyberControl.getConfig(machineId);
        const rawFlag = parsedUrl.searchParams.get('raw') === '1';
        const queryName = parsedUrl.searchParams.get('name') || '';
        const qSuffix = queryName ? `?name=${encodeURIComponent(queryName)}` : '';
        if (method === 'GET' && rawFlag) {
          await cyberControl.handleRawFrame(cfg.machine_id, res, false);
          return true;
        }
        if (method === 'POST') {
          await cyberControl.handleRawFrame(cfg.machine_id, res, true);
          return true;
        }
        if (cfg.effective_mode === 'remote_api') {
          if (method === 'GET' || method === 'DELETE') {
            const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, `/api/control/screenshot${qSuffix}`, method);
            sendJson(res, statusCode, data);
            return true;
          }
        } else {
          if (method === 'GET') {
            const meta = cyberControl._readAgentMeta(cfg.machine_id);
            sendJson(res, 200, { ok: true, mode: 'agent', items: meta.media.filter(m => m.category === 'screenshot') });
            return true;
          }
          if (method === 'DELETE') {
            sendJson(res, 200, cyberControl._deleteAgentMedia(cfg.machine_id, 'screenshot', queryName));
            return true;
          }
        }
      }

      // 03 Live Cast
      if (subPath === '/live-cast' && method === 'GET') {
        const cfg = cyberControl.getConfig(machineId);
        if (cfg.effective_mode === 'remote_api') {
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, '/api/control/live-cast', 'GET');
          sendJson(res, statusCode, {
            ...data,
            frame_endpoint: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/live-cast/frame.png`
          });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          mode: 'agent',
          frame_endpoint: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/live-cast/frame.png`,
          ws_paths: {
            interactive: `/api/v1/cyber-control/${encodeURIComponent(cfg.machine_id)}/websockify`
          }
        });
        return true;
      }

      if (subPath === '/live-cast/frame.png' && method === 'GET') {
        await cyberControl.handleRawFrame(machineId, res, false);
        return true;
      }

      // 04 Note
      if (subPath === '/note') {
        const cfg = cyberControl.getConfig(machineId);
        const noteId = parsedUrl.searchParams.get('id') || '';
        const qSuffix = noteId ? `?id=${encodeURIComponent(noteId)}` : '';
        if (cfg.effective_mode === 'remote_api') {
          const body = method === 'POST' ? await readJsonBody(req) : undefined;
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, `/api/control/note${qSuffix}`, method, body);
          sendJson(res, statusCode, data);
          return true;
        }
        const meta = cyberControl._readAgentMeta(cfg.machine_id);
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, mode: 'agent', notes: meta.notes });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const text = String(body.body || '').trim();
          if (!text) {
            sendJson(res, 400, { ok: false, error: 'Note body is required' });
            return true;
          }
          const id = meta.nextNoteId++;
          const note = { id, body: text, author: req.adminUser || 'admin', created_at: new Date().toISOString() };
          meta.notes.unshift(note);
          cyberControl._writeAgentMeta(cfg.machine_id, meta);
          sendJson(res, 200, { ok: true, id, note });
          return true;
        }
        if (method === 'DELETE') {
          const before = meta.notes.length;
          meta.notes = meta.notes.filter(n => String(n.id) !== String(noteId));
          cyberControl._writeAgentMeta(cfg.machine_id, meta);
          sendJson(res, 200, { ok: true, deleted: noteId, removed: meta.notes.length < before });
          return true;
        }
      }

      // 05 Voice Note
      if (subPath === '/voice-note') {
        const cfg = cyberControl.getConfig(machineId);
        const queryName = parsedUrl.searchParams.get('name') || '';
        const qSuffix = queryName ? `?name=${encodeURIComponent(queryName)}` : '';
        if (cfg.effective_mode === 'remote_api') {
          if (method === 'GET' || method === 'DELETE') {
            const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, `/api/control/voice-note${qSuffix}`, method);
            sendJson(res, statusCode, data);
            return true;
          }
          if (method === 'POST') {
            const { sess } = cyberControl.requireRemoteSession(cfg.machine_id);
            const ctype = req.headers['content-type'] || 'audio/ogg';
            const fwdHeaders = { 'Content-Type': ctype };
            if (req.headers['content-length']) fwdHeaders['Content-Length'] = req.headers['content-length'];
            const resp = await cyberControl._upstreamRequest(cfg.base_url, `/api/control/voice-note${qSuffix}`, {
              method: 'POST',
              token: sess.token,
              headers: fwdHeaders,
              streamBodyFrom: req,
              maxBytes: MAX_MEDIA_BYTES,
              timeoutMs: 120000
            });
            const parsed = cyberControl._parseUpstreamJson(resp);
            sendJson(res, resp.statusCode, cyberControl._rewriteMediaUrls(cfg.machine_id, { mode: 'remote_api', ...parsed }));
            return true;
          }
        } else {
          if (method === 'GET') {
            const meta = cyberControl._readAgentMeta(cfg.machine_id);
            sendJson(res, 200, { ok: true, mode: 'agent', items: meta.media.filter(m => m.category === 'voice') });
            return true;
          }
          if (method === 'POST') {
            const entry = await cyberControl._saveAgentMediaStream(cfg.machine_id, 'voice', req, queryName, 'voice', '.ogg', MAX_MEDIA_BYTES);
            sendJson(res, 200, { ok: true, mode: 'agent', item: entry });
            return true;
          }
          if (method === 'DELETE') {
            sendJson(res, 200, cyberControl._deleteAgentMedia(cfg.machine_id, 'voice', queryName));
            return true;
          }
        }
      }

      // 06 Video Cast (up to 2 GB streaming)
      if (subPath === '/video-cast') {
        const cfg = cyberControl.getConfig(machineId);
        const queryName = parsedUrl.searchParams.get('name') || '';
        const qSuffix = queryName ? `?name=${encodeURIComponent(queryName)}` : '';
        if (cfg.effective_mode === 'remote_api') {
          if (method === 'GET' || method === 'DELETE') {
            const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, `/api/control/video-cast${qSuffix}`, method);
            sendJson(res, statusCode, data);
            return true;
          }
          if (method === 'POST') {
            const { sess } = cyberControl.requireRemoteSession(cfg.machine_id);
            const ctype = req.headers['content-type'] || 'video/mp4';
            const fwdHeaders = { 'Content-Type': ctype };
            if (req.headers['content-length']) fwdHeaders['Content-Length'] = req.headers['content-length'];
            const resp = await cyberControl._upstreamRequest(cfg.base_url, `/api/control/video-cast${qSuffix}`, {
              method: 'POST',
              token: sess.token,
              headers: fwdHeaders,
              streamBodyFrom: req,
              maxBytes: MAX_VIDEO_UPLOAD_BYTES,
              timeoutMs: 600000
            });
            const parsed = cyberControl._parseUpstreamJson(resp);
            sendJson(res, resp.statusCode, cyberControl._rewriteMediaUrls(cfg.machine_id, { mode: 'remote_api', ...parsed }));
            return true;
          }
        } else {
          if (method === 'GET') {
            const meta = cyberControl._readAgentMeta(cfg.machine_id);
            sendJson(res, 200, { ok: true, mode: 'agent', items: meta.media.filter(m => m.category === 'video') });
            return true;
          }
          if (method === 'POST') {
            const entry = await cyberControl._saveAgentMediaStream(cfg.machine_id, 'video', req, queryName, 'video', '.mp4', MAX_VIDEO_UPLOAD_BYTES);
            sendJson(res, 200, { ok: true, mode: 'agent', item: entry });
            return true;
          }
          if (method === 'DELETE') {
            sendJson(res, 200, cyberControl._deleteAgentMedia(cfg.machine_id, 'video', queryName));
            return true;
          }
        }
      }

      // 07 Lock / Unlock Screen
      if (subPath === '/lock-screen' || subPath === '/unlock-screen') {
        const cfg = cyberControl.getConfig(machineId);
        if (cfg.effective_mode === 'remote_api') {
          const upstreamPath = subPath === '/unlock-screen' ? '/api/control/unlock-screen' : '/api/control/lock-screen';
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, upstreamPath, method);
          logAudit('cyber_control_lock', req.adminUser || 'admin', cfg.machine_id, `${method} ${upstreamPath}`);
          sendJson(res, statusCode, data);
          return true;
        }
        const meta = cyberControl._readAgentMeta(cfg.machine_id);
        if (subPath === '/lock-screen' && method === 'GET') {
          sendJson(res, 200, { ok: true, mode: 'agent', screen_locked: Boolean(meta.screen_locked) });
          return true;
        }
        const isUnlock = (subPath === '/unlock-screen' || (subPath === '/lock-screen' && method === 'DELETE'));
        const rpcType = isUnlock ? 'UnlockScreen' : 'LockScreen';
        const rpcRes = await sendAgentRequest(cfg.machine_id, rpcType, {}, 10000);
        meta.screen_locked = !isUnlock ? true : !(rpcRes && rpcRes.unlocked);
        cyberControl._writeAgentMeta(cfg.machine_id, meta);
        logAudit('cyber_control_lock', req.adminUser || 'admin', cfg.machine_id, `${rpcType} dispatched`);
        sendJson(res, 200, { ok: true, mode: 'agent', screen_locked: meta.screen_locked, result: rpcRes });
        return true;
      }

      // 08 Shutdown
      if (subPath === '/shutdown' && method === 'POST') {
        const cfg = cyberControl.getConfig(machineId);
        if (cfg.effective_mode === 'remote_api') {
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, '/api/control/shutdown', 'POST');
          logAudit('cyber_control_shutdown', req.adminUser || 'admin', cfg.machine_id, 'Remote Cyber Control shutdown invoked', 'warning');
          sendJson(res, statusCode, data);
          return true;
        }
        const rpcRes = await sendAgentRequest(cfg.machine_id, 'ShutdownHost', { reason: 'Cyber Control Panel Shutdown' }, 10000);
        logAudit('cyber_control_shutdown', req.adminUser || 'admin', cfg.machine_id, 'Agent host shutdown initiated', 'warning');
        sendJson(res, 200, { ok: true, mode: 'agent', ...rpcRes });
        return true;
      }

      // 09 Restart
      if (subPath === '/restart' && method === 'POST') {
        const cfg = cyberControl.getConfig(machineId);
        if (cfg.effective_mode === 'remote_api') {
          const { statusCode, data } = await cyberControl.proxyRemoteJson(cfg.machine_id, '/api/control/restart', 'POST');
          logAudit('cyber_control_restart', req.adminUser || 'admin', cfg.machine_id, 'Remote Cyber Control restart invoked', 'warning');
          sendJson(res, statusCode, data);
          return true;
        }
        const rpcRes = await sendAgentRequest(cfg.machine_id, 'RebootHost', { reason: 'Cyber Control Panel Restart' }, 10000);
        logAudit('cyber_control_restart', req.adminUser || 'admin', cfg.machine_id, 'Agent host reboot initiated', 'warning');
        sendJson(res, 200, { ok: true, mode: 'agent', ...rpcRes });
        return true;
      }

      // Media File & Video Stream Proxy (/media/file/:name & /media/video/:name)
      if ((subPath.startsWith('/media/file/') || subPath.startsWith('/media/video/')) && method === 'GET') {
        const isVideo = subPath.startsWith('/media/video/');
        const rawName = subPath.slice(isVideo ? '/media/video/'.length : '/media/file/'.length);
        const filename = decodeURIComponent(rawName || '');
        await cyberControl.streamMedia(machineId, isVideo ? 'video' : 'file', filename, req, res);
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown Cyber Control endpoint: ${method} ${subPath}` });
      return true;
    } catch (err) {
      sendErr(res, err);
      return true;
    }
  };
}

function handleCyberControlWsUpgrade(deps, wssCyberControl, request, socket, head, parsedUrl) {
  const { cyberControl, verifyOrigin, db, sendServerCommand, tunnelManager } = deps;
  const route = parseRoute(parsedUrl.pathname);
  if (!route || route.subPath !== '/websockify') {
    socket.destroy();
    return;
  }
  const machineId = route.machineId;

  // 1. CSWSH Origin check
  const originCheck = verifyOrigin(request);
  if (!originCheck.authorized) {
    socket.write(`HTTP/1.1 ${originCheck.status || 403} Forbidden\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{"error":"${originCheck.error}"}\r\n`);
    socket.destroy();
    return;
  }

  // 2. Reject raw pairing_key / token bypass
  const directCred = parsedUrl.searchParams.get('pairing_key') || parsedUrl.searchParams.get('pair');
  const wsToken = parsedUrl.searchParams.get('ws_token') || parsedUrl.searchParams.get('token');
  if (directCred || (tunnelManager && tunnelManager.pairingKey && wsToken === tunnelManager.pairingKey)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{"error":"Use single-use /vnc/ws-token instead of pairing key"}\r\n');
    socket.destroy();
    return;
  }

  // 3. Consume single-use ws_token
  const auth = cyberControl.consumeWsToken(wsToken, machineId);
  if (!auth.valid) {
    const code = auth.status || 401;
    socket.write(`HTTP/1.1 ${code} ${code === 403 ? 'Forbidden' : 'Unauthorized'}\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{"error":"${auth.error}"}\r\n`);
    socket.destroy();
    return;
  }

  const cfg = cyberControl.getConfig(machineId);
  const viewOnly = auth.viewOnly || parsedUrl.searchParams.get('view_only') === '1';

  if (cfg.effective_mode === 'remote_api') {
    let sess;
    try {
      sess = cyberControl.requireRemoteSession(cfg.machine_id).sess;
    } catch (e) {
      socket.write(`HTTP/1.1 ${e.statusCode || 404} Not Found\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{"error":"${e.message}"}\r\n`);
      socket.destroy();
      return;
    }

    const baseU = new URL(cfg.base_url);
    const wsProto = baseU.protocol === 'https:' ? 'wss:' : 'ws:';
    const upstreamPath = viewOnly ? '/websockify' : `/websockify-admin?token=${encodeURIComponent(sess.token)}`;
    const upstreamUrl = `${wsProto}//${baseU.host}${upstreamPath}`;

    wssCyberControl.handleUpgrade(request, socket, head, (clientWs) => {
      const subProtoHeader = request.headers['sec-websocket-protocol'];
      const subProtocols = subProtoHeader ? subProtoHeader.split(',').map(s => s.trim()).filter(Boolean) : undefined;
      const upstreamWs = new WebSocket(upstreamUrl, subProtocols);
      const pending = [];

      upstreamWs.on('open', () => {
        while (pending.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
          const item = pending.shift();
          upstreamWs.send(item.data, { binary: item.isBinary });
        }
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
          pending.push({ data, isBinary });
        }
      });

      const closeBoth = (code) => {
        try { if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) clientWs.close(code || 1000); } catch (_) {}
        try { if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) upstreamWs.close(code || 1000); } catch (_) {}
      };
      upstreamWs.on('close', (c) => closeBoth(c === 1005 || c === 1006 ? 1000 : c));
      upstreamWs.on('error', () => closeBoth(1011));
      clientWs.on('close', () => closeBoth(1000));
      clientWs.on('error', () => closeBoth(1011));
    });
    return;
  }

  // Native agent mode: tunnel RFB WebSocket frames directly over agent TCP TunnelOpenStream (port 5901 / 5900)
  const targetPort = viewOnly ? cfg.view_only_port : cfg.interactive_port;
  wssCyberControl.handleUpgrade(request, socket, head, (clientWs) => {
    const streamId = 'cc_vnc_' + crypto.randomUUID().slice(0, 8);
    db.tunnelStreams.set(streamId, { wsClient: clientWs, isWsUpgrade: false });
    sendServerCommand(cfg.machine_id, {
      type: 'TunnelOpenStream',
      payload: { tunnel_id: `cyber_control_${cfg.machine_id}`, stream_id: streamId, target_port: targetPort }
    });

    clientWs.on('message', (data) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      sendServerCommand(cfg.machine_id, {
        type: 'TunnelData',
        payload: {
          tunnel_id: `cyber_control_${cfg.machine_id}`,
          stream_id: streamId,
          data_base64: buf.toString('base64')
        }
      });
    });

    clientWs.on('close', () => {
      sendServerCommand(cfg.machine_id, {
        type: 'TunnelCloseStream',
        payload: { tunnel_id: `cyber_control_${cfg.machine_id}`, stream_id: streamId }
      });
      db.tunnelStreams.delete(streamId);
    });
  });
}

module.exports = {
  createCyberControlHandler,
  handleCyberControlWsUpgrade
};
