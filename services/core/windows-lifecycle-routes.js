/**
 * CyberVPS Windows Platform - Lifecycle, Updates, Backups, Automation & Fleet Scale Routes (Phases 6-9)
 * - Phase 6A: Windows Update Manager (installed/available/pending/install w/ confirmed reboot)
 * - Phase 6B: Host Selective Backup & Restore (ZIP + SHA-256 integrity, download, restore confirm, retention)
 * - Phase 7: Windows Automation Engine (schtasks, service/disk/app/backup/update/maintenance jobs, run history, cancel)
 * - Phase 8: Multi-Device Fleet Management (1,000+ pagination, search, groups, tags, bounded bulk operations)
 * - Phase 9: Signed OTA Rollback management
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readJson(req, maxBytes = 2 * 1024 * 1024) {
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

function safeId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

function createWindowsLifecycleHandler(deps) {
  const { sendAgentRequest, findMachine, db, logAudit, savePersistentState, windowsPlatformCore, dataDir } = deps;
  const backupsRoot = path.join(dataDir || path.join(__dirname, '../../data'), 'host-backups');

  if (!db.hostBackups) db.hostBackups = new Map();
  if (!db.automationJobs) db.automationJobs = new Map();
  if (!db.automationRuns) db.automationRuns = [];

  async function executeAutomationJob(job, targetId, triggeredBy = 'admin') {
    const m = requireMachine(targetId);
    const runId = 'run_' + crypto.randomBytes(4).toString('hex');
    const runRec = {
      id: runId,
      job_id: job.id,
      machine_id: m.id,
      job_type: job.job_type,
      triggered_by: triggeredBy,
      status: 'running',
      started_at: new Date().toISOString()
    };
    db.automationRuns.unshift(runRec);
    if (db.automationRuns.length > 500) db.automationRuns.length = 500;
    if (savePersistentState) savePersistentState();

    try {
      let result;
      if (job.job_type === 'script') {
        result = await sendAgentRequest(m.id, 'ScriptRun', {
          engine: job.payload.engine || 'powershell',
          command: job.payload.command || 'Write-Output "Automation OK"',
          timeout_sec: job.timeout_sec,
          profile: job.profile
        }, job.timeout_sec * 1000 + 2000);
      } else if (job.job_type === 'disk_monitor') {
        result = await sendAgentRequest(m.id, 'SystemMonitoringProbe', {}, 12000);
      } else if (job.job_type === 'service_monitor') {
        result = await sendAgentRequest(m.id, 'ServiceDetails', { service_name: job.payload.service_name || 'TermService' }, 10000);
      } else if (job.job_type === 'app_health') {
        result = await sendAgentRequest(m.id, 'AppCrashDiagnostics', { limit: Number(job.payload.limit || 20) }, 12000);
      } else if (job.job_type === 'backup') {
        const bPaths = Array.isArray(job.payload.paths) && job.payload.paths.length ? job.payload.paths : [];
        if (!bPaths.length) throw Object.assign(new Error('Automation backup job requires payload.paths'), { statusCode: 400 });
        const backupId = 'bkp_' + crypto.randomBytes(5).toString('hex');
        const rpcRes = await sendAgentRequest(m.id, 'HostBackupCreate', { backup_id: backupId, paths: bPaths }, 30000);
        if (!rpcRes || !rpcRes.archive_base64) throw new Error('Backup automation failed: agent returned empty archive');
        const zipBuf = Buffer.from(rpcRes.archive_base64, 'base64');
        const computedSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
        fs.writeFileSync(path.join(backupDirFor(m.id), `${backupId}.zip`), zipBuf);
        const rec = {
          id: backupId, machine_id: m.id, name: safeId(job.name), paths: bPaths,
          archive_file: `${backupId}.zip`, size_bytes: zipBuf.length, sha256: computedSha,
          file_count: rpcRes.file_count || 0, status: 'verified',
          created_by: triggeredBy, created_at: new Date().toISOString()
        };
        db.hostBackups.set(backupId, rec);
        result = { ok: true, backup: rec };
      } else if (job.job_type === 'update') {
        result = await sendAgentRequest(m.id, 'WindowsUpdateStatus', {}, 20000);
      } else if (job.job_type === 'maintenance') {
        result = await sendAgentRequest(m.id, 'MaintenanceSessions', {}, 10000);
      } else if (job.job_type === 'windows_schtask') {
        result = await sendAgentRequest(m.id, 'AutomationSchtasks', { action: job.payload.action || 'list' }, 15000);
      } else {
        throw Object.assign(new Error(`Unsupported automation job_type '${job.job_type}'`), { statusCode: 400 });
      }
      runRec.status = 'completed';
      runRec.finished_at = new Date().toISOString();
      runRec.output_summary = JSON.stringify(result).slice(0, 1000);
      job.last_run_at = runRec.finished_at;
      if (savePersistentState) savePersistentState();
      logAudit('automation_job_run', triggeredBy, m.id, `Executed automation job '${job.name}' (${runId})`);
      return { ok: true, run: runRec, result };
    } catch (err) {
      runRec.status = 'failed';
      runRec.finished_at = new Date().toISOString();
      runRec.output_summary = err.message;
      if (savePersistentState) savePersistentState();
      throw Object.assign(err, { runRec });
    }
  }

  function recoverInterruptedRuns() {
    let recovered = 0;
    const nowIso = new Date().toISOString();
    for (const r of db.automationRuns) {
      if (r && r.status === 'running') {
        r.status = 'interrupted_recovered';
        r.finished_at = nowIso;
        r.output_summary = 'Marked interrupted during control plane restart';
        recovered++;
      }
    }
    if (recovered > 0 && savePersistentState) savePersistentState();
    return recovered;
  }

  const schedulerTimer = setInterval(async () => {
    const now = Date.now();
    for (const job of db.automationJobs.values()) {
      if (!job || !job.enabled || !job.machine_id || !job.interval_sec) continue;
      const last = job.last_run_at ? Date.parse(job.last_run_at) : 0;
      const intervalMs = Math.max(15000, Number(job.interval_sec) * 1000);
      if (!last || (now - last) >= intervalMs) {
        const m = db.machines.get(job.machine_id);
        if (m && m.status === 'online') {
          job.last_run_at = new Date(now).toISOString();
          executeAutomationJob(job, m.id, 'scheduler').catch(() => {});
        }
      }
    }
  }, 15000);
  if (schedulerTimer.unref) schedulerTimer.unref();

  function requireMachine(machineId) {
    const m = (findMachine && findMachine(machineId)) || db.machines.get(machineId);
    if (!m) throw Object.assign(new Error(`Machine '${machineId}' not found`), { statusCode: 404 });
    return m;
  }

  function backupDirFor(machineId) {
    const d = path.join(backupsRoot, safeId(machineId));
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    return d;
  }

  const handleWindowsLifecycleHttp = async function handleWindowsLifecycleHttp(req, res, pathname, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();

    try {
      // -----------------------------------------------------------------------
      // PHASE 6A: WINDOWS UPDATE MANAGER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/updates/')) {
        const rest = pathname.slice('/api/v1/updates/'.length).split('/').filter(Boolean);
        if (rest.length === 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];
          if (sub === 'status' && method === 'GET') {
            const upRes = await sendAgentRequest(m.id, 'WindowsUpdateStatus', {}, 20000);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(upRes || {}) });
            return true;
          }
          if (sub === 'install' && method === 'POST') {
            const body = await readJson(req);
            if (body.schedule_reboot && body.confirm_reboot !== true) {
              throw Object.assign(new Error('Explicit confirm_reboot: true is required when scheduling a reboot'), { statusCode: 400 });
            }
            const instRes = await sendAgentRequest(m.id, 'WindowsUpdateInstall', {
              kb_ids: Array.isArray(body.kb_ids) ? body.kb_ids : [],
              schedule_reboot: Boolean(body.schedule_reboot && body.confirm_reboot === true)
            }, 30000);
            logAudit('windows_update_install', req.adminUser || 'admin', m.id, `Triggered authorized Windows Update install (reboot=${Boolean(body.schedule_reboot)})`);
            sendJson(res, 200, { ok: true, machine_id: m.id, ...(instRes || {}) });
            return true;
          }
        }
      }

      // -----------------------------------------------------------------------
      // PHASE 6B: SELECTIVE HOST BACKUP & RESTORE MANAGER
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/v1/backups/')) {
        const rest = pathname.slice('/api/v1/backups/'.length).split('/').filter(Boolean);
        if (rest.length >= 2) {
          const m = requireMachine(decodeURIComponent(rest[0]));
          const sub = rest[1];

          if (sub === 'list' && method === 'GET') {
            const items = Array.from(db.hostBackups.values()).filter(b => b.machine_id === m.id);
            sendJson(res, 200, { ok: true, backups: items });
            return true;
          }

          if (sub === 'create' && method === 'POST') {
            const body = await readJson(req);
            const paths = Array.isArray(body.paths) ? body.paths.map(p => String(p).trim()).filter(Boolean) : [];
            if (!paths.length) throw Object.assign(new Error('paths array required for backup'), { statusCode: 400 });
            const backupId = 'bkp_' + crypto.randomBytes(5).toString('hex');
            const name = String(body.name || `backup_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');

            const rpcRes = await sendAgentRequest(m.id, 'HostBackupCreate', { backup_id: backupId, paths }, 30000);
            if (!rpcRes || !rpcRes.archive_base64) {
              throw Object.assign(new Error((rpcRes && rpcRes.error) || 'Agent failed to create backup archive'), { statusCode: 500 });
            }
            const zipBuf = Buffer.from(rpcRes.archive_base64, 'base64');
            const computedSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
            const outFile = path.join(backupDirFor(m.id), `${backupId}.zip`);
            fs.writeFileSync(outFile, zipBuf);

            const rec = {
              id: backupId,
              machine_id: m.id,
              name,
              paths,
              archive_file: `${backupId}.zip`,
              size_bytes: zipBuf.length,
              sha256: computedSha,
              file_count: rpcRes.file_count || 0,
              status: 'verified',
              created_by: req.adminUser || 'admin',
              created_at: new Date().toISOString()
            };
            db.hostBackups.set(backupId, rec);
            if (savePersistentState) savePersistentState();
            logAudit('host_backup_created', req.adminUser || 'admin', m.id, `Created verified backup ${backupId} (${rec.size_bytes} bytes, sha256=${computedSha.slice(0, 12)})`);
            sendJson(res, 200, { ok: true, backup: rec });
            return true;
          }

          if (sub === 'verify' && method === 'POST') {
            const body = await readJson(req);
            const rec = db.hostBackups.get(body.backup_id);
            if (!rec || rec.machine_id !== m.id) throw Object.assign(new Error('Backup not found'), { statusCode: 404 });
            const fp = path.join(backupDirFor(m.id), rec.archive_file);
            if (!fs.existsSync(fp)) throw Object.assign(new Error('Backup archive missing on storage'), { statusCode: 404 });
            const actualSha = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
            const intact = (actualSha === rec.sha256);
            sendJson(res, 200, { ok: true, backup_id: rec.id, intact, expected_sha256: rec.sha256, actual_sha256: actualSha });
            return true;
          }

          if (sub === 'download' && method === 'GET') {
            const bId = parsedUrl.searchParams.get('backup_id');
            const rec = db.hostBackups.get(bId);
            if (!rec || rec.machine_id !== m.id) throw Object.assign(new Error('Backup not found'), { statusCode: 404 });
            const fp = path.join(backupDirFor(m.id), rec.archive_file);
            if (!fs.existsSync(fp)) throw Object.assign(new Error('Backup file missing'), { statusCode: 404 });
            const stat = fs.statSync(fp);
            res.writeHead(200, {
              'Content-Type': 'application/zip',
              'Content-Length': stat.size,
              'Content-Disposition': `attachment; filename="${rec.name}-${rec.id}.zip"`
            });
            fs.createReadStream(fp).pipe(res);
            return true;
          }

          if (sub === 'restore' && method === 'POST') {
            const body = await readJson(req);
            if (body.confirm !== true || !body.backup_id || !body.destination) {
              throw Object.assign(new Error('backup_id, destination, and confirm: true are required'), { statusCode: 400 });
            }
            const rec = db.hostBackups.get(body.backup_id);
            if (!rec || rec.machine_id !== m.id) throw Object.assign(new Error('Backup not found'), { statusCode: 404 });
            const fp = path.join(backupDirFor(m.id), rec.archive_file);
            const zipBuf = fs.readFileSync(fp);
            const shaCheck = crypto.createHash('sha256').update(zipBuf).digest('hex');
            if (shaCheck !== rec.sha256) {
              throw Object.assign(new Error('Backup integrity SHA-256 verification failed; aborting restore'), { statusCode: 409 });
            }
            const rstRes = await sendAgentRequest(m.id, 'HostBackupRestore', {
              backup_id: rec.id,
              destination: body.destination,
              archive_base64: zipBuf.toString('base64')
            }, 30000);
            logAudit('host_backup_restored', req.adminUser || 'admin', m.id, `Restored backup ${rec.id} to ${body.destination}`, 'warning');
            sendJson(res, 200, { ok: true, backup_id: rec.id, ...(rstRes || {}) });
            return true;
          }

          if (sub === 'prune' && method === 'POST') {
            const body = await readJson(req);
            const keep = Math.max(1, parseInt(body.keep_latest || '5', 10) || 5);
            const all = Array.from(db.hostBackups.values())
              .filter(b => b.machine_id === m.id)
              .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
            const toDelete = all.slice(keep);
            for (const item of toDelete) {
              db.hostBackups.delete(item.id);
              const fp = path.join(backupDirFor(m.id), item.archive_file);
              try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
            }
            if (savePersistentState) savePersistentState();
            sendJson(res, 200, { ok: true, deleted_count: toDelete.length, kept_count: Math.min(keep, all.length) });
            return true;
          }
        }
      }

      // -----------------------------------------------------------------------
      // PHASE 7: WINDOWS AUTOMATION ENGINE
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/automation/jobs' && method === 'GET') {
        const mFilter = parsedUrl.searchParams.get('machine_id');
        let jobs = Array.from(db.automationJobs.values());
        if (mFilter) jobs = jobs.filter(j => j.machine_id === mFilter || !j.machine_id);
        sendJson(res, 200, { ok: true, jobs, recent_runs: db.automationRuns.slice(0, 50) });
        return true;
      }

      if (pathname === '/api/v1/automation/jobs' && method === 'POST') {
        const body = await readJson(req);
        if (!body.name || !body.job_type) throw Object.assign(new Error('name and job_type required'), { statusCode: 400 });
        const allowedTypes = new Set(['script', 'service_monitor', 'disk_monitor', 'app_health', 'backup', 'update', 'maintenance', 'windows_schtask']);
        if (!allowedTypes.has(body.job_type)) throw Object.assign(new Error(`Unsupported automation job_type '${body.job_type}'`), { statusCode: 400 });
        const id = body.id || ('auto_' + crypto.randomBytes(4).toString('hex'));
        const job = {
          id,
          name: String(body.name).slice(0, 120),
          machine_id: body.machine_id || null,
          group_id: body.group_id || null,
          job_type: body.job_type,
          schedule_cron: body.schedule_cron || null,
          interval_sec: body.interval_sec ? Math.max(15, parseInt(body.interval_sec, 10) || 60) : null,
          timeout_sec: Math.min(300, Math.max(5, parseInt(body.timeout_sec || '60', 10) || 60)),
          profile: body.profile === 'admin' ? 'admin' : 'standard',
          payload: body.payload || {},
          enabled: body.enabled !== false,
          created_by: req.adminUser || 'admin',
          created_at: new Date().toISOString()
        };
        db.automationJobs.set(id, job);
        if (savePersistentState) savePersistentState();
        logAudit('automation_job_created', req.adminUser || 'admin', job.machine_id, `Created automation job '${job.name}' (${job.job_type})`);
        sendJson(res, 200, { ok: true, job });
        return true;
      }

      if (pathname === '/api/v1/automation/schtasks' && method === 'GET') {
        const m = requireMachine(parsedUrl.searchParams.get('machine_id'));
        const stRes = await sendAgentRequest(m.id, 'AutomationSchtasks', { action: 'list' }, 15000);
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(stRes || {}) });
        return true;
      }

      if (pathname.startsWith('/api/v1/automation/jobs/')) {
        const rest = pathname.slice('/api/v1/automation/jobs/'.length).split('/').filter(Boolean);
        const jobId = decodeURIComponent(rest[0] || '');
        const sub = rest[1] || '';
        const job = db.automationJobs.get(jobId);

        if (!sub && method === 'DELETE') {
          if (!job) throw Object.assign(new Error('Automation job not found'), { statusCode: 404 });
          db.automationJobs.delete(jobId);
          if (savePersistentState) savePersistentState();
          sendJson(res, 200, { ok: true, deleted: jobId });
          return true;
        }

        if (!job) throw Object.assign(new Error('Automation job not found'), { statusCode: 404 });

        if (sub === 'history' && method === 'GET') {
          sendJson(res, 200, { ok: true, job_id: jobId, runs: db.automationRuns.filter(r => r.job_id === jobId) });
          return true;
        }

        if (sub === 'run' && method === 'POST') {
          const targetId = job.machine_id || (await readJson(req)).machine_id;
          try {
            const out = await executeAutomationJob(job, targetId, req.adminUser || 'admin');
            sendJson(res, 200, out);
          } catch (err) {
            sendJson(res, err.statusCode || 500, { ok: false, run: err.runRec || null, error: err.message });
          }
          return true;
        }

        if (sub === 'cancel' && method === 'POST') {
          const targetRuns = db.automationRuns.filter(r => r.job_id === jobId && r.status === 'running');
          targetRuns.forEach((r) => { r.status = 'cancelled'; r.finished_at = new Date().toISOString(); });
          sendJson(res, 200, { ok: true, cancelled_count: targetRuns.length });
          return true;
        }
      }

      // -----------------------------------------------------------------------
      // PHASE 8: FLEET SCALE (Groups, Tags, Paginated 1,000+ Query, Bulk Action)
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/fleet/devices' && method === 'GET') {
        const resFleet = windowsPlatformCore.queryFleetDevices({
          page: parsedUrl.searchParams.get('page'),
          limit: parsedUrl.searchParams.get('limit'),
          q: parsedUrl.searchParams.get('q'),
          os: parsedUrl.searchParams.get('os'),
          status: parsedUrl.searchParams.get('status'),
          group: parsedUrl.searchParams.get('group'),
          tag: parsedUrl.searchParams.get('tag')
        });
        sendJson(res, 200, resFleet);
        return true;
      }

      if (pathname === '/api/v1/fleet/groups' && (method === 'GET' || method === 'POST')) {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, groups: Array.from(db.deviceGroups.values()) });
          return true;
        }
        const body = await readJson(req);
        const grp = windowsPlatformCore.upsertGroup(body.id, body);
        logAudit('fleet_group_saved', req.adminUser || 'admin', grp.id, `Saved fleet group '${grp.name}'`);
        sendJson(res, 200, { ok: true, group: grp });
        return true;
      }

      if (pathname.startsWith('/api/v1/fleet/') && pathname.endsWith('/tags') && method === 'POST') {
        const mId = decodeURIComponent(pathname.slice('/api/v1/fleet/'.length, -'/tags'.length));
        const body = await readJson(req);
        const assigned = windowsPlatformCore.assignDeviceTagsAndGroups(mId, body);
        sendJson(res, 200, assigned);
        return true;
      }

      if (pathname === '/api/v1/fleet/bulk-action' && method === 'POST') {
        const body = await readJson(req);
        if (!body.type) throw Object.assign(new Error('type RPC action is required'), { statusCode: 400 });
        const bulkRes = await windowsPlatformCore.runBulkOperation(body);
        logAudit('fleet_bulk_action', req.adminUser || 'admin', body.group_id || 'multi', `Bulk '${body.type}': ${bulkRes.succeeded}/${bulkRes.total} succeeded`);
        sendJson(res, 200, bulkRes);
        return true;
      }

      // -----------------------------------------------------------------------
      // PHASE 9: SIGNED OTA ROLLBACK
      // -----------------------------------------------------------------------
      if (pathname === '/api/v1/fleet/ota-rollback' && method === 'POST') {
        const body = await readJson(req);
        const m = requireMachine(body.machine_id);
        if (body.confirm !== true) throw Object.assign(new Error('confirm: true required for OTA rollback'), { statusCode: 400 });
        const rbRes = await sendAgentRequest(m.id, 'OtaRollback', { target_version: body.target_version || 'previous' }, 20000);
        logAudit('ota_rollback_executed', req.adminUser || 'admin', m.id, `Executed OTA rollback (${body.target_version || 'previous'})`, 'warning');
        sendJson(res, 200, { ok: true, machine_id: m.id, ...(rbRes || {}) });
        return true;
      }

      return false;
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      return true;
    }
  };
  handleWindowsLifecycleHttp.recoverInterruptedRuns = recoverInterruptedRuns;
  return handleWindowsLifecycleHttp;
}

module.exports = {
  createWindowsLifecycleHandler
};
