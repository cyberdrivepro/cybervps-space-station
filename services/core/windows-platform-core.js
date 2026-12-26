/**
 * CyberVPS Windows Agent Platform Core
 * - Phase 1: Command Replay/HMAC Envelope Signing + Diagnostics Bundle Export
 * - Phase 8: 1,000+ Scale Fleet Search, Groups, Tags, Pagination & Bounded Bulk Ops
 * - Phase 9: OTA Rollback History & Release Verification Metadata
 */

const crypto = require('crypto');

class WindowsPlatformCore {
  constructor(options = {}) {
    this.db = options.db;
    this.sendAgentRequest = options.sendAgentRequest;
    this.findMachine = options.findMachine;
    this.savePersistentState = options.savePersistentState || (() => {});
    this.logAudit = options.logAudit || (() => {});
    this.getSecret = options.getSecret || (() => process.env.PAIRING_KEY || '');
    // Sliding window replay nonce cache
    this.seenNonces = new Map();
    this.maxNonceAgeMs = options.maxNonceAgeMs || 5 * 60 * 1000;

    if (!this.db.deviceGroups) this.db.deviceGroups = new Map();
    if (!this.db.deviceTags) this.db.deviceTags = new Map();
    if (!this.db.otaRollbackHistory) this.db.otaRollbackHistory = new Map();
  }

  /**
   * Signs an outgoing control-plane -> agent command with nonce, issued_at, and HMAC-SHA256.
   */
  signCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return cmd;
    const secret = String(this.getSecret() || 'cybervps_ephemeral');
    const nonce = cmd.nonce || crypto.randomBytes(12).toString('hex');
    const issuedAt = cmd.issued_at || Date.now();
    const msgType = String(cmd.type || '');
    const reqId = (cmd.payload && cmd.payload.request_id) || '';
    const hmac = crypto.createHmac('sha256', secret)
      .update(`${msgType}:${reqId}:${nonce}:${issuedAt}`)
      .digest('hex');
    return {
      ...cmd,
      nonce,
      issued_at: issuedAt,
      hmac_sig: hmac
    };
  }

  verifyNonceFreshness(nonce, issuedAt) {
    if (!nonce || typeof nonce !== 'string') return { valid: false, reason: 'missing_nonce' };
    const now = Date.now();
    const ts = Number(issuedAt || now);
    if (isNaN(ts) || Math.abs(now - ts) > this.maxNonceAgeMs) {
      return { valid: false, reason: 'timestamp_out_of_window' };
    }
    if (this.seenNonces.has(nonce)) {
      return { valid: false, reason: 'replay_detected' };
    }
    this.seenNonces.set(nonce, now);
    if (this.seenNonces.size > 5000) {
      const cutoff = now - this.maxNonceAgeMs;
      for (const [k, v] of this.seenNonces.entries()) {
        if (v < cutoff) this.seenNonces.delete(k);
      }
    }
    return { valid: true };
  }

  async generateDiagnosticsBundle(machineId) {
    const m = (this.findMachine && this.findMachine(machineId)) || this.db.machines.get(machineId);
    if (!m) {
      throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    }
    let agentDiag = null;
    let agentError = null;
    if (m.status === 'online') {
      try {
        agentDiag = await this.sendAgentRequest(m.id, 'AgentDiagnosticsBundle', {}, 12000);
      } catch (e) {
        agentError = e.message;
      }
    }
    const recentAudits = (this.db.auditLogs || [])
      .filter(a => a.machine_id === m.id || a.target === m.id)
      .slice(0, 50);

    return {
      ok: true,
      bundle_version: '1.0.0',
      generated_at: new Date().toISOString(),
      machine: {
        id: m.id,
        hostname: m.hostname,
        os: m.os,
        os_version: m.os_version || (agentDiag && agentDiag.os_version) || '',
        arch: m.arch,
        agent_version: m.agent_version,
        status: m.status,
        virtual_ip: m.virtual_ip || null,
        last_seen: m.last_seen,
        telemetry: m.telemetry || {}
      },
      agent_diagnostics: agentDiag,
      agent_error: agentError,
      recent_audits: recentAudits
    };
  }

  // Phase 8 Fleet Scale Helpers (Groups, Tags, Paginated Search, Bounded Bulk Ops)
  upsertGroup(id, { name, description = '', policy = {} }) {
    const gid = String(id || ('grp_' + crypto.randomBytes(4).toString('hex'))).trim();
    if (!name || typeof name !== 'string') {
      throw Object.assign(new Error('Group name is required'), { statusCode: 400 });
    }
    const existing = this.db.deviceGroups.get(gid) || {};
    const group = {
      id: gid,
      name: name.trim().slice(0, 120),
      description: String(description || '').slice(0, 500),
      policy: typeof policy === 'object' && policy ? policy : (existing.policy || {}),
      members: Array.isArray(existing.members) ? existing.members : [],
      created_at: existing.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    this.db.deviceGroups.set(gid, group);
    this.savePersistentState();
    return group;
  }

  assignDeviceTagsAndGroups(machineId, { tags, groups }) {
    const m = (this.findMachine && this.findMachine(machineId)) || this.db.machines.get(machineId);
    if (!m) {
      throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    }
    if (Array.isArray(tags)) {
      const cleanTags = Array.from(new Set(tags.map(t => String(t).trim()).filter(Boolean))).slice(0, 32);
      m.tags = cleanTags;
      this.db.deviceTags.set(m.id, cleanTags);
    }
    if (Array.isArray(groups)) {
      const cleanGroups = Array.from(new Set(groups.map(g => String(g).trim()).filter(Boolean))).slice(0, 16);
      m.groups = cleanGroups;
      for (const grp of this.db.deviceGroups.values()) {
        grp.members = (grp.members || []).filter(id => id !== m.id);
        if (cleanGroups.includes(grp.id) || cleanGroups.includes(grp.name)) {
          grp.members.push(m.id);
        }
      }
    }
    this.savePersistentState();
    return { ok: true, machine_id: m.id, tags: m.tags || [], groups: m.groups || [] };
  }

  queryFleetDevices(params = {}) {
    const page = Math.max(1, parseInt(params.page || '1', 10) || 1);
    const limit = Math.min(250, Math.max(1, parseInt(params.limit || '50', 10) || 50));
    const q = String(params.q || '').toLowerCase().trim();
    const osFilter = String(params.os || '').toLowerCase().trim();
    const statusFilter = String(params.status || '').toLowerCase().trim();
    const groupFilter = String(params.group || '').toLowerCase().trim();
    const tagFilter = String(params.tag || '').toLowerCase().trim();

    let items = Array.from(this.db.machines.values()).map((m) => ({
      ...m,
      tags: m.tags || this.db.deviceTags.get(m.id) || [],
      groups: m.groups || []
    }));

    if (q) {
      items = items.filter(m =>
        String(m.id || '').toLowerCase().includes(q) ||
        String(m.hostname || '').toLowerCase().includes(q) ||
        String(m.virtual_ip || '').toLowerCase().includes(q) ||
        (m.tags || []).some(t => t.toLowerCase().includes(q))
      );
    }
    if (osFilter) items = items.filter(m => String(m.os || '').toLowerCase().includes(osFilter));
    if (statusFilter) items = items.filter(m => String(m.status || '').toLowerCase() === statusFilter);
    if (groupFilter) items = items.filter(m => (m.groups || []).some(g => g.toLowerCase() === groupFilter));
    if (tagFilter) items = items.filter(m => (m.tags || []).some(t => t.toLowerCase() === tagFilter));

    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const paged = items.slice(offset, offset + limit);

    return {
      ok: true,
      page,
      limit,
      total,
      total_pages: totalPages,
      online_count: items.filter(m => m.status === 'online').length,
      devices: paged
    };
  }

  async runBulkOperation({ machine_ids = [], group_id = '', type, payload = {}, concurrency = 10, timeoutMs = 10000 }) {
    let targets = Array.isArray(machine_ids) ? [...machine_ids] : [];
    if (group_id && this.db.deviceGroups.has(group_id)) {
      const grp = this.db.deviceGroups.get(group_id);
      targets.push(...(grp.members || []));
    }
    targets = Array.from(new Set(targets)).filter(Boolean);
    const maxConc = Math.min(25, Math.max(1, parseInt(concurrency, 10) || 10));
    const results = [];
    let idx = 0;

    async function worker(self) {
      while (idx < targets.length) {
        const currentIdx = idx++;
        const mId = targets[currentIdx];
        try {
          const r = await self.sendAgentRequest(mId, type, payload, timeoutMs);
          results.push({ machine_id: mId, ok: true, result: r });
        } catch (err) {
          results.push({ machine_id: mId, ok: false, error: err.message });
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(maxConc, Math.max(1, targets.length)); i++) {
      workers.push(worker(this));
    }
    await Promise.all(workers);

    return {
      ok: true,
      total: targets.length,
      succeeded: results.filter(r => r.ok).length,
      failed: results.filter(r => !r.ok).length,
      results
    };
  }
}

module.exports = {
  WindowsPlatformCore
};
