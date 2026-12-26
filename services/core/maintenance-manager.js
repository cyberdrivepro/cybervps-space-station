/**
 * CyberVPS Space Station - Admin Maintenance Mode Manager
 * Handles stateful per-machine maintenance lifecycle, targeted RDP/desktop sessions,
 * optional temporary read-only file protection + ACL restoration, scheduled activation,
 * automatic expiration, crash/restart recovery, and admin bypass audit logging.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SYSTEM_PROTECTED_ROOTS = new Set([
  '/', '\\', 'C:', 'C:\\', 'C:/', 'C:\\WINDOWS', 'C:/WINDOWS',
  '/BIN', '/SBIN', '/USR', '/ETC', '/BOOT', '/SYS', '/PROC', '/VAR', '/LIB'
]);

function sanitizeFolder(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

function normalizeProtectedPaths(rawPaths) {
  if (!Array.isArray(rawPaths)) return [];
  const out = [];
  for (const raw of rawPaths) {
    const p = String(raw || '').trim();
    if (!p || p.includes('\0') || p.includes('..')) {
      throw Object.assign(new Error(`Unsafe protected path rejected: '${p}'`), { statusCode: 400 });
    }
    const upper = p.replace(/[/\\]+$/, '').toUpperCase() || p.toUpperCase();
    if (SYSTEM_PROTECTED_ROOTS.has(upper) || SYSTEM_PROTECTED_ROOTS.has(p.toUpperCase())) {
      throw Object.assign(new Error(`Cannot alter permissions on global OS root '${p}'`), { statusCode: 400 });
    }
    if (!out.includes(p)) out.push(p);
  }
  return out.slice(0, 32);
}

class MaintenanceManager {
  constructor(options = {}) {
    this.db = options.db;
    this.dataDir = options.dataDir || path.join(__dirname, '../../data');
    this.storeDir = path.join(this.dataDir, 'maintenance');
    this.sendAgentRequest = options.sendAgentRequest;
    this.findMachine = options.findMachine;
    this.savePersistentState = options.savePersistentState || (() => {});
    this.logAudit = options.logAudit || (() => {});
    this._watcher = null;
    this._inFlightExpiry = new Set();

    if (!this.db.maintenanceStates) {
      this.db.maintenanceStates = new Map();
    }
  }

  _ensureStoreDir() {
    if (!fs.existsSync(this.storeDir)) {
      fs.mkdirSync(this.storeDir, { recursive: true });
    }
  }

  _stateFile(machineId) {
    return path.join(this.storeDir, `${sanitizeFolder(machineId)}.json`);
  }

  _persistMachineRecord(rec) {
    try {
      this._ensureStoreDir();
      const target = this._stateFile(rec.machine_id);
      const tmp = `${target}.tmp.${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), 'utf8');
      try {
        fs.renameSync(tmp, target);
      } catch (_) {
        fs.copyFileSync(tmp, target);
        try { fs.unlinkSync(tmp); } catch (__) {}
      }
    } catch (_) {}
    this.savePersistentState();
  }

  loadPersistedFiles() {
    try {
      if (!fs.existsSync(this.storeDir)) return;
      for (const file of fs.readdirSync(this.storeDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(this.storeDir, file), 'utf8'));
          if (parsed && parsed.machine_id && !this.db.maintenanceStates.has(parsed.machine_id)) {
            this.db.maintenanceStates.set(parsed.machine_id, parsed);
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  resolveMachine(machineId) {
    const m = (this.findMachine && this.findMachine(machineId)) || this.db.machines.get(machineId);
    const id = m ? m.id : String(machineId || '').trim();
    return { machine: m || null, machineId: id };
  }

  _defaultState(machineId) {
    return {
      machine_id: machineId,
      active: false,
      status: 'idle',
      emergency: false,
      mode: 'manual',
      title: 'System Under Administrator Maintenance',
      notice_message: 'Scheduled administrator maintenance is in progress. Please wait while configuration and service checks complete.',
      progress_pct: 0,
      duration_minutes: 10,
      started_at: null,
      expires_at: null,
      scheduled_start_at: null,
      ended_at: null,
      updated_at: new Date().toISOString(),
      target_scope: 'selected',
      target_sessions: [],
      file_protection: {
        enabled: false,
        paths: [],
        snapshot_id: null,
        status: 'inactive',
        protected_count: 0,
        restored_at: null,
        last_error: null
      },
      pending_agent_sync: false,
      recovery_action: null,
      initiated_by: null,
      recovered_from_restart: false,
      activity_log: []
    };
  }

  _getOrCreateState(machineId) {
    const { machineId: id } = this.resolveMachine(machineId);
    if (!this.db.maintenanceStates.has(id)) {
      this.db.maintenanceStates.set(id, this._defaultState(id));
    }
    return this.db.maintenanceStates.get(id);
  }

  _appendActivity(rec, action, actor, detail) {
    if (!Array.isArray(rec.activity_log)) rec.activity_log = [];
    rec.activity_log.unshift({
      id: 'mnt_' + crypto.randomBytes(4).toString('hex'),
      timestamp: new Date().toISOString(),
      action,
      actor: actor || 'admin',
      detail: String(detail || '')
    });
    if (rec.activity_log.length > 100) rec.activity_log.length = 100;
  }

  getState(machineId) {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    const rec = this._getOrCreateState(id);
    const now = Date.now();
    const expiresMs = rec.expires_at ? Date.parse(rec.expires_at) : 0;
    const remainingSec = (rec.active && expiresMs > now) ? Math.ceil((expiresMs - now) / 1000) : 0;
    return {
      ...rec,
      hostname: (machine && machine.hostname) || id,
      os: (machine && machine.os) || 'Unknown',
      agent_status: machine ? machine.status : 'unknown',
      remaining_sec: remainingSec
    };
  }

  getPublicNoticeState(machineId) {
    const s = this.getState(machineId);
    return {
      machine_id: s.machine_id,
      hostname: s.hostname,
      active: Boolean(s.active),
      status: s.status,
      emergency: Boolean(s.emergency),
      title: s.title || 'System Under Administrator Maintenance',
      notice_message: s.notice_message || 'Scheduled administrator maintenance is in progress.',
      progress_pct: Number(s.progress_pct || 0),
      started_at: s.started_at,
      expires_at: s.expires_at,
      remaining_sec: s.remaining_sec,
      updated_at: s.updated_at
    };
  }

  listAll() {
    const results = [];
    const seen = new Set();
    for (const m of this.db.machines.values()) {
      seen.add(m.id);
      results.push(this.getState(m.id));
    }
    for (const id of this.db.maintenanceStates.keys()) {
      if (!seen.has(id)) results.push(this.getState(id));
    }
    return results;
  }

  async getSessions(machineId) {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    if (!machine) {
      throw Object.assign(new Error(`Machine '${machineId}' not found in fleet`), { statusCode: 404 });
    }
    let sessions = [];
    let isSession0 = false;
    let source = 'cached';
    if (machine.status === 'online') {
      try {
        const rpc = await this.sendAgentRequest(id, 'MaintenanceSessions', {}, 10000);
        if (rpc && Array.isArray(rpc.sessions)) {
          sessions = rpc.sessions;
          isSession0 = Boolean(rpc.is_session_0);
          source = rpc.source || 'agent_live';
        }
      } catch (_) {
        try {
          const desk = await this.sendAgentRequest(id, 'DesktopStatus', {}, 8000);
          if (desk && Array.isArray(desk.active_sessions)) {
            sessions = desk.active_sessions;
            isSession0 = Boolean(desk.is_session_0);
            source = 'desktop_status_fallback';
          }
        } catch (__) {}
      }
    }
    return {
      ok: true,
      machine_id: id,
      hostname: machine.hostname || id,
      os: machine.os || 'Unknown',
      agent_status: machine.status,
      is_session_0: isSession0,
      source,
      sessions
    };
  }

  async activate(machineId, opts = {}, adminUser = 'admin') {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    if (!machine) {
      throw Object.assign(new Error(`Machine '${machineId}' not found in fleet`), { statusCode: 404 });
    }
    const rec = this._getOrCreateState(id);
    const emergency = Boolean(opts.emergency);
    const mode = emergency ? 'emergency' : (opts.duration_minutes ? 'timed' : (opts.mode === 'manual' ? 'manual' : 'timed'));
    const rawDur = opts.duration_minutes;
    let durationMin = null;
    if (rawDur !== null && rawDur !== undefined && rawDur !== '' && rawDur !== 'manual') {
      const parsedDur = parseInt(rawDur, 10);
      if (isNaN(parsedDur) || parsedDur < 1 || parsedDur > 1440) {
        throw Object.assign(new Error('duration_minutes must be between 1 and 1440 minutes (or null/manual)'), { statusCode: 400 });
      }
      durationMin = parsedDur;
    }

    const noticeMsg = String(opts.notice_message || (emergency
      ? 'Emergency administrator maintenance activated. Work is being safeguarded while system checks complete.'
      : 'Scheduled administrator maintenance is in progress. Please do not close active applications.')).trim().slice(0, 500);
    const progressPct = Math.min(100, Math.max(0, Number.isFinite(Number(opts.progress_pct)) ? Number(opts.progress_pct) : 15));
    const targetScope = opts.target_scope === 'all_shared' ? 'all_shared' : 'selected';
    let targetSessions = Array.isArray(opts.target_sessions) ? opts.target_sessions.map(s => ({
      id: String(typeof s === 'object' ? s.id : s),
      user: typeof s === 'object' ? (s.user || 'User') : 'User',
      session_name: typeof s === 'object' ? (s.session_name || '') : ''
    })).filter(s => s.id) : [];

    // Resolve all active shared sessions when target_scope === 'all_shared' and none explicitly listed
    if (targetScope === 'all_shared' && targetSessions.length === 0 && machine.status === 'online') {
      try {
        const sessInfo = await this.getSessions(id);
        targetSessions = (sessInfo.sessions || []).filter(s => String(s.id) !== '0');
      } catch (_) {}
    }

    const protInput = opts.file_protection || {};
    const protEnabled = Boolean(protInput.enabled);
    const protPaths = protEnabled ? normalizeProtectedPaths(protInput.paths || []) : [];

    const nowMs = Date.now();
    const expiresIso = durationMin ? new Date(nowMs + durationMin * 60 * 1000).toISOString() : null;

    rec.active = true;
    rec.status = 'active';
    rec.emergency = emergency;
    rec.mode = mode;
    rec.title = 'System Under Administrator Maintenance';
    rec.notice_message = noticeMsg;
    rec.progress_pct = progressPct;
    rec.duration_minutes = durationMin;
    rec.started_at = new Date(nowMs).toISOString();
    rec.expires_at = expiresIso;
    rec.scheduled_start_at = null;
    rec.ended_at = null;
    rec.updated_at = new Date(nowMs).toISOString();
    rec.target_scope = targetScope;
    rec.target_sessions = targetSessions;
    rec.initiated_by = adminUser;
    rec.recovered_from_restart = false;
    rec.file_protection = {
      enabled: protEnabled,
      paths: protPaths,
      snapshot_id: protEnabled ? ('acl_' + crypto.randomBytes(4).toString('hex')) : null,
      status: protEnabled && protPaths.length > 0 ? 'applying' : 'inactive',
      protected_count: 0,
      restored_at: null,
      last_error: null
    };

    let agentSync = { synced: false, error: null };
    if (machine.status === 'online') {
      try {
        const rpcRes = await this.sendAgentRequest(id, 'MaintenanceActivate', {
          machine_id: id,
          title: rec.title,
          notice_message: rec.notice_message,
          progress_pct: rec.progress_pct,
          started_at: rec.started_at,
          expires_at: rec.expires_at,
          target_scope: rec.target_scope,
          target_sessions: rec.target_sessions,
          file_protection: {
            enabled: protEnabled,
            paths: protPaths,
            snapshot_id: rec.file_protection.snapshot_id
          },
          launch_local_notice: Boolean(opts.launch_local_notice),
          public_url_path: `/maintenance?machine_id=${encodeURIComponent(id)}`
        }, 15000);
        agentSync = { synced: true, result: rpcRes || {} };
        rec.pending_agent_sync = false;
        rec.recovery_action = null;
        if (protEnabled) {
          rec.file_protection.status = (rpcRes && rpcRes.file_protection && rpcRes.file_protection.status) || 'protected';
          rec.file_protection.protected_count = (rpcRes && rpcRes.file_protection && rpcRes.file_protection.protected_count) || protPaths.length;
          if (rpcRes && rpcRes.file_protection && rpcRes.file_protection.error) {
            rec.file_protection.last_error = rpcRes.file_protection.error;
          }
        }
      } catch (err) {
        agentSync = { synced: false, error: err.message };
        rec.pending_agent_sync = true;
        rec.recovery_action = 'activate';
        if (protEnabled) rec.file_protection.last_error = err.message;
      }
    } else {
      rec.pending_agent_sync = true;
      rec.recovery_action = 'activate';
    }

    const auditAction = emergency ? 'maintenance_emergency_activated' : 'maintenance_activated';
    const detail = `${emergency ? 'Emergency ' : ''}Maintenance activated (${durationMin ? durationMin + 'm' : 'manual'}, scope=${targetScope}, sessions=${targetSessions.length}, acl=${protEnabled ? protPaths.length : 0})`;
    this._appendActivity(rec, auditAction, adminUser, detail);
    this.logAudit(auditAction, adminUser, id, detail, emergency ? 'warning' : 'info');
    this._persistMachineRecord(rec);

    return { ok: true, state: this.getState(id), agent_sync: agentSync };
  }

  async schedule(machineId, opts = {}, adminUser = 'admin') {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    if (!machine) {
      throw Object.assign(new Error(`Machine '${machineId}' not found in fleet`), { statusCode: 404 });
    }
    const startMs = Date.parse(opts.scheduled_start_at);
    if (!opts.scheduled_start_at || isNaN(startMs)) {
      throw Object.assign(new Error('Valid scheduled_start_at ISO timestamp is required'), { statusCode: 400 });
    }
    const rec = this._getOrCreateState(id);
    const protInput = opts.file_protection || {};
    const protEnabled = Boolean(protInput.enabled);
    const protPaths = protEnabled ? normalizeProtectedPaths(protInput.paths || []) : [];

    rec.active = false;
    rec.status = 'scheduled';
    rec.emergency = false;
    rec.mode = 'scheduled';
    rec.scheduled_start_at = new Date(startMs).toISOString();
    rec.duration_minutes = opts.duration_minutes ? parseInt(opts.duration_minutes, 10) : 10;
    rec.notice_message = String(opts.notice_message || rec.notice_message).trim().slice(0, 500);
    rec.target_scope = opts.target_scope === 'all_shared' ? 'all_shared' : 'selected';
    rec.target_sessions = Array.isArray(opts.target_sessions) ? opts.target_sessions : [];
    rec.file_protection = {
      enabled: protEnabled,
      paths: protPaths,
      snapshot_id: null,
      status: 'scheduled',
      protected_count: 0,
      restored_at: null,
      last_error: null
    };
    rec.initiated_by = adminUser;
    rec.updated_at = new Date().toISOString();

    const detail = `Scheduled maintenance for ${rec.scheduled_start_at} (${rec.duration_minutes || 'manual'}m)`;
    this._appendActivity(rec, 'maintenance_scheduled', adminUser, detail);
    this.logAudit('maintenance_scheduled', adminUser, id, detail);
    this._persistMachineRecord(rec);
    return { ok: true, state: this.getState(id) };
  }

  async updateProgress(machineId, opts = {}, adminUser = 'admin') {
    const rec = this._getOrCreateState(machineId);
    if (!rec.active) {
      throw Object.assign(new Error('Maintenance mode is not currently active'), { statusCode: 400 });
    }
    if (opts.progress_pct !== undefined) {
      rec.progress_pct = Math.min(100, Math.max(0, Number(opts.progress_pct) || 0));
    }
    if (opts.notice_message !== undefined) {
      rec.notice_message = String(opts.notice_message || '').trim().slice(0, 500) || rec.notice_message;
    }
    if (opts.extend_minutes) {
      const ext = Math.max(1, Math.min(1440, parseInt(opts.extend_minutes, 10) || 5));
      const base = rec.expires_at ? Math.max(Date.now(), Date.parse(rec.expires_at)) : Date.now();
      rec.expires_at = new Date(base + ext * 60 * 1000).toISOString();
      rec.duration_minutes = (rec.duration_minutes || 0) + ext;
    }
    rec.updated_at = new Date().toISOString();

    const { machine } = this.resolveMachine(rec.machine_id);
    if (machine && machine.status === 'online') {
      try {
        await this.sendAgentRequest(rec.machine_id, 'MaintenanceUpdate', {
          notice_message: rec.notice_message,
          progress_pct: rec.progress_pct,
          expires_at: rec.expires_at
        }, 8000);
      } catch (_) {}
    }
    this._appendActivity(rec, 'maintenance_updated', adminUser, `Progress=${rec.progress_pct}%${opts.extend_minutes ? ' +' + opts.extend_minutes + 'm' : ''}`);
    this.logAudit('maintenance_updated', adminUser, rec.machine_id, `Updated maintenance status (progress=${rec.progress_pct}%)`);
    this._persistMachineRecord(rec);
    return { ok: true, state: this.getState(rec.machine_id) };
  }

  async deactivate(machineId, opts = {}, adminUser = 'admin') {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    const rec = this._getOrCreateState(id);
    const isRecovery = Boolean(opts.recovery);
    const isExpiry = opts.reason === 'expired';
    const nextStatus = isRecovery ? 'recovered' : (isExpiry ? 'expired' : 'idle');

    let agentRestore = { synced: false, restored_count: 0, error: null };
    if (machine && machine.status === 'online') {
      try {
        const rpcType = isRecovery ? 'MaintenanceRecover' : 'MaintenanceDeactivate';
        const rpcRes = await this.sendAgentRequest(id, rpcType, {
          machine_id: id,
          reason: opts.reason || (isRecovery ? 'manual_recovery' : 'admin_deactivated'),
          restore_acl: true,
          snapshot_id: rec.file_protection && rec.file_protection.snapshot_id
        }, 15000);
        agentRestore = {
          synced: true,
          restored_count: (rpcRes && rpcRes.restored_count) || 0,
          result: rpcRes || {}
        };
        rec.pending_agent_sync = false;
        rec.recovery_action = null;
      } catch (err) {
        agentRestore = { synced: false, error: err.message };
        rec.pending_agent_sync = true;
        rec.recovery_action = 'deactivate_and_restore';
      }
    } else if (rec.active || (rec.file_protection && rec.file_protection.enabled)) {
      rec.pending_agent_sync = true;
      rec.recovery_action = 'deactivate_and_restore';
    }

    rec.active = false;
    rec.status = nextStatus;
    rec.emergency = false;
    rec.scheduled_start_at = null;
    rec.progress_pct = isExpiry || !isRecovery ? 100 : rec.progress_pct;
    rec.ended_at = new Date().toISOString();
    rec.updated_at = rec.ended_at;
    if (rec.file_protection) {
      if (agentRestore.synced && rec.file_protection.enabled) {
        rec.file_protection.status = 'restored';
        rec.file_protection.restored_at = new Date().toISOString();
        rec.file_protection.last_error = null;
      } else if (!rec.file_protection.enabled) {
        rec.file_protection.status = 'inactive';
      } else if (!agentRestore.synced) {
        rec.file_protection.status = 'pending_restore';
      }
    }

    const evtName = isRecovery ? 'maintenance_recovered' : (isExpiry ? 'maintenance_expired' : 'maintenance_deactivated');
    const detail = `Maintenance ended (${opts.reason || evtName}); agent_synced=${agentRestore.synced}`;
    this._appendActivity(rec, evtName, adminUser, detail);
    this.logAudit(evtName, adminUser, id, detail, isRecovery ? 'warning' : 'info');
    this._persistMachineRecord(rec);
    return { ok: true, state: this.getState(id), agent_restore: agentRestore };
  }

  async terminateSession(machineId, opts = {}, adminUser = 'admin') {
    const { machine, machineId: id } = this.resolveMachine(machineId);
    if (!machine) {
      throw Object.assign(new Error(`Machine '${machineId}' not found in fleet`), { statusCode: 404 });
    }
    const sessId = String(opts.session_id || '').trim();
    if (!sessId) {
      throw Object.assign(new Error('session_id is required'), { statusCode: 400 });
    }
    if (opts.confirm !== true) {
      throw Object.assign(new Error('Explicit administrator confirmation (confirm: true) is required to terminate an active session'), { statusCode: 400 });
    }

    const rpcRes = await this.sendAgentRequest(id, 'DesktopAction', {
      action: 'terminate_session',
      params: { session_id: sessId }
    }, 12000);

    const rec = this._getOrCreateState(id);
    const reason = String(opts.reason || 'Administrator maintenance session cleanup').slice(0, 200);
    this._appendActivity(rec, 'maintenance_session_terminated', adminUser, `Terminated session ${sessId}: ${reason}`);
    this.logAudit('maintenance_session_terminated', adminUser, id, `Admin terminated RDP/desktop session ${sessId}: ${reason}`, 'warning');
    this._persistMachineRecord(rec);
    return { ok: true, machine_id: id, session_id: sessId, result: rpcRes };
  }

  recordBypassAccess(machineId, opts = {}, adminUser = 'admin', clientIp = 'unknown') {
    const { machineId: id } = this.resolveMachine(machineId);
    const rec = this._getOrCreateState(id);
    const action = String(opts.action || 'background_admin_access').slice(0, 120);
    const detail = String(opts.detail || `Authorized administrator bypassed active maintenance screen for '${action}'`).slice(0, 300);
    this._appendActivity(rec, 'maintenance_admin_bypass', adminUser, `${detail} (ip=${clientIp})`);
    this.logAudit('maintenance_admin_bypass', adminUser, id, `${detail} (ip=${clientIp})`, 'info');
    this._persistMachineRecord(rec);
    return {
      ok: true,
      bypass_authorized: true,
      machine_id: id,
      maintenance_active: Boolean(rec.active),
      user: adminUser,
      recorded_at: new Date().toISOString()
    };
  }

  async onAgentConnected(machineId) {
    const rec = this.db.maintenanceStates.get(machineId);
    if (!rec) return;
    const now = Date.now();
    if (rec.active && rec.expires_at && Date.parse(rec.expires_at) <= now) {
      await this.deactivate(machineId, { reason: 'expired', recovery: false }, 'system_auto_expiry').catch(() => {});
      return;
    }
    if (rec.pending_agent_sync) {
      if (rec.recovery_action === 'deactivate_and_restore' || !rec.active) {
        try {
          await this.sendAgentRequest(machineId, 'MaintenanceRecover', {
            machine_id: machineId,
            reason: 'reconnect_acl_restore',
            restore_acl: true,
            snapshot_id: rec.file_protection && rec.file_protection.snapshot_id
          }, 12000);
          rec.pending_agent_sync = false;
          rec.recovery_action = null;
          if (rec.file_protection && rec.file_protection.enabled) {
            rec.file_protection.status = 'restored';
            rec.file_protection.restored_at = new Date().toISOString();
          }
          this._appendActivity(rec, 'maintenance_reconnect_restored', 'system', 'Delivered queued ACL restoration on agent reconnect');
          this._persistMachineRecord(rec);
        } catch (_) {}
      } else if (rec.active) {
        try {
          await this.sendAgentRequest(machineId, 'MaintenanceActivate', {
            machine_id: machineId,
            title: rec.title,
            notice_message: rec.notice_message,
            progress_pct: rec.progress_pct,
            started_at: rec.started_at,
            expires_at: rec.expires_at,
            target_scope: rec.target_scope,
            target_sessions: rec.target_sessions,
            file_protection: rec.file_protection
          }, 12000);
          rec.pending_agent_sync = false;
          rec.recovery_action = null;
          this._persistMachineRecord(rec);
        } catch (_) {}
      }
    }
  }

  reconcileOnStartup() {
    this.loadPersistedFiles();
    const now = Date.now();
    for (const rec of this.db.maintenanceStates.values()) {
      if (rec.active) {
        if (rec.expires_at && Date.parse(rec.expires_at) <= now) {
          rec.active = false;
          rec.status = 'expired';
          rec.recovered_from_restart = true;
          rec.ended_at = new Date(now).toISOString();
          rec.updated_at = rec.ended_at;
          rec.pending_agent_sync = true;
          rec.recovery_action = 'deactivate_and_restore';
          if (rec.file_protection && rec.file_protection.enabled) {
            rec.file_protection.status = 'pending_restore';
          }
          this._appendActivity(rec, 'maintenance_startup_expired', 'system', 'Expired during Control Plane restart; queued host restoration');
          this._persistMachineRecord(rec);
        } else {
          rec.recovered_from_restart = true;
          this._appendActivity(rec, 'maintenance_startup_resumed', 'system', 'Resumed active maintenance window after server restart');
          this._persistMachineRecord(rec);
        }
      }
    }
  }

  async _tick() {
    const now = Date.now();
    for (const rec of this.db.maintenanceStates.values()) {
      if (rec.active && rec.expires_at && Date.parse(rec.expires_at) <= now) {
        if (!this._inFlightExpiry.has(rec.machine_id)) {
          this._inFlightExpiry.add(rec.machine_id);
          this.deactivate(rec.machine_id, { reason: 'expired' }, 'system_scheduler')
            .catch(() => {})
            .finally(() => this._inFlightExpiry.delete(rec.machine_id));
        }
      } else if (!rec.active && rec.status === 'scheduled' && rec.scheduled_start_at && Date.parse(rec.scheduled_start_at) <= now) {
        if (!this._inFlightExpiry.has(rec.machine_id)) {
          this._inFlightExpiry.add(rec.machine_id);
          this.activate(rec.machine_id, {
            duration_minutes: rec.duration_minutes,
            notice_message: rec.notice_message,
            target_scope: rec.target_scope,
            target_sessions: rec.target_sessions,
            file_protection: rec.file_protection,
            progress_pct: 10
          }, rec.initiated_by || 'scheduler')
            .catch(() => {})
            .finally(() => this._inFlightExpiry.delete(rec.machine_id));
        }
      }
    }
  }

  startWatcher(intervalMs = 1000) {
    if (this._watcher) return;
    this._watcher = setInterval(() => {
      this._tick().catch(() => {});
    }, intervalMs);
    if (this._watcher.unref) this._watcher.unref();
  }

  stopWatcher() {
    if (this._watcher) {
      clearInterval(this._watcher);
      this._watcher = null;
    }
  }
}

module.exports = {
  MaintenanceManager,
  normalizeProtectedPaths
};
