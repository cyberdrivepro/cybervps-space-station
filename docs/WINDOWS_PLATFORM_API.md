# CyberVPS Windows Agent Platform — Modular API Reference

All protected routes require `Authorization: Bearer <token>` or `X-CVPS-Pairing-Key` (and reject read-only `viewer` role on mutations and sensitive Windows admin modules with `403`).

## 1. Agent Core & Diagnostics (Phase 1)
- `GET|POST /api/v1/agents/:id/diagnostics-bundle` — Collects OS edition/build/arch, Python runtime, privilege info, redacted agent log tail, and control plane audits.

## 2. Files, Scripts, Processes, Services & Apps (Phase 2)
- `GET /api/v1/files/volumes?machine_id=:id` — Enumerates Windows volumes (`C:\`, `D:\`, ...) with capacity metrics.
- `POST /api/v1/files/copy` `{ machine_id, source, destination, backup? }` — Copies files/folders (rejects protected OS paths).
- `POST /api/v1/files/sync` `{ machine_id, source, destination }` — Non-destructive changed-file folder sync.
- `GET /api/v1/files/acl?machine_id=:id&path=:p` & `POST /api/v1/files/acl` `{ machine_id, path, action }` — Reads `icacls`/mode and applies authorized `readonly`/`writable`/`icacls_grant` permissions.
- `POST /api/v1/terminal/script/run`, `GET /api/v1/terminal/script/status`, `POST /api/v1/terminal/script/cancel` — Runs PowerShell/CMD/Python/Node/Git with `cwd`, `env`, `timeout_sec`, background tracking & fail-closed `admin` check.
- `GET /api/v1/processes/tree?machine_id=:id` — Process parent-child (`ppid`) list with critical Windows process protection (`smss`, `csrss`, `lsass`, `services`, `wininit`).
- `GET|POST /api/v1/services/config`, `GET /api/v1/services/events` — Startup type, `sc qfailure` recovery info, and Service Control Manager events.
- `GET /api/v1/apps/startup`, `GET /api/v1/apps/crash-diagnostics`, `POST /api/v1/apps/package/deploy` (`winget`).

## 3. Remote Desktop Monitors & Session Manager (Phase 3)
- `GET /api/v1/remote-desktop/monitors?machine_id=:id` — Enumerates physical monitors (`EnumDisplayMonitors`).
- `GET /api/v1/sessions/:id/inspect`, `POST /api/v1/sessions/:id/disconnect`, `POST /api/v1/sessions/:id/logoff` (`confirm: true` required) — Session & RDP/NLA/Windows Home detection.

## 4. Monitoring, Hardware, Network & Firewall (Phase 4)
- `GET /api/v1/monitoring/:id/metrics`, `GET /api/v1/monitoring/:id/history`, `GET|POST /api/v1/monitoring/thresholds`, `GET /api/v1/monitoring/alerts`
- `GET /api/v1/hardware/:id` — CIM/WMI hardware model, CPU, GPU, physical disks.
- `GET /api/v1/network/:id/overview`, `GET /api/v1/network/:id/public-ip`, `POST /api/v1/network/:id/ping`, `POST /api/v1/network/:id/port-check`
- `GET /api/v1/firewall/:id/status`, `POST /api/v1/firewall/:id/rules`

## 5. Security Center, Registry & Event Viewer (Phase 5)
- `GET /api/v1/security/:id/center` — Defender status, local users/groups (no passwords), cert store, agent SHA-256.
- `GET /api/v1/registry/:id/browse`, `GET /api/v1/registry/:id/export`, `GET /api/v1/registry/:id/snapshots`, `POST /api/v1/registry/:id/set` (auto pre-edit backup, `confirm: true` required, critical hives blocked `403`), `POST /api/v1/registry/:id/restore`.
- `GET /api/v1/eventviewer/:id/logs?log_name=...&level=...&event_id=...&search=...&format=json|csv`

## 6. Windows Update, Backup & Restore, Maintenance, Automation, Fleet Scale & Rollback (Phases 6–9)
- `GET /api/v1/updates/:id/status`, `POST /api/v1/updates/:id/install` (`confirm_reboot: true` required for reboot scheduling).
- `GET /api/v1/backups/:id/list`, `POST /api/v1/backups/:id/create`, `POST /api/v1/backups/:id/verify`, `GET /api/v1/backups/:id/download`, `POST /api/v1/backups/:id/restore` (`confirm: true`), `POST /api/v1/backups/:id/prune`.
- `GET|POST /api/v1/automation/jobs`, `POST /api/v1/automation/jobs/:id/run`, `POST /api/v1/automation/jobs/:id/cancel`, `GET /api/v1/automation/jobs/:id/history`, `DELETE /api/v1/automation/jobs/:id`, `GET /api/v1/automation/schtasks`.
- `GET /api/v1/fleet/devices?page=&limit=&q=&os=&status=&group=&tag=`, `GET|POST /api/v1/fleet/groups`, `POST /api/v1/fleet/:id/tags`, `POST /api/v1/fleet/bulk-action`.
- `POST /api/v1/fleet/ota-rollback` (`confirm: true`), plus `ANY /api/v1/cyber-control/:id/*`, `GET /maintenance`, `GET /api/v1/maintenance/public-status`, and `/api/v1/maintenance/:id/*`.
