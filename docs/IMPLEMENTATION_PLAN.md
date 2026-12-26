# CyberVPS Ultimate Windows Agent Platform — Phased Implementation Plan

Every phase builds directly on the existing Node.js >= 22 Control Plane (`services/server.js`), Python 3 agent (`agent/universal-agent.py`), Windows installers, and modular dashboard (`apps/dashboard/src/`), with **build + full test verification after every phase**.

---

## Phase 1 — Windows Agent Core, Enrollment, Service & Replay Security
- **Backend**: Add DB migration `migrations/004_windows_platform.sql` (device groups/tags, alerts, automation rules/runs, host backups, registry snapshots, update jobs). Add command nonce/timestamp replay guard in `sendAgentRequest` + `handleAgentMessage`, plus `diagnostics-bundle` endpoint (`/api/v1/agents/:id/diagnostics-bundle`). Optional TLS/mTLS server configuration (`CYBERVPS_TLS_CERT`, `CYBERVPS_TLS_KEY`, `CYBERVPS_MTLS_CA`).
- **Installers & Agent**: Enhance `CyberVPS-Setup.cs`, `generate-msi.ps1` (valid parameter passing + service task invoke), and `agent/universal-agent.py` (OS version/edition/build/arch reporting including Windows 10/11/Server 2016–2025 + x64/ARM64 detection, command replay tracking, diagnostic bundle generator).
- **Tests**: Add `tests/test-phase1-agent-core.js` covering Windows identity, replay protection, diagnostics bundle, and installer manifest checks.

## Phase 2 — File Manager, Terminal, Process & Services Upgrades
- **Backend + Agent (`services/core/windows-ops-routes.js` + `universal-agent.py`)**:
  - **Files**: Volume enumeration (`FileVolumes`), `FileCopy`, folder sync (`FileSync`), preview metadata, automatic `.bak` backup before overwrite/delete, NTFS ACL reader (`FileAclGet`) & authorized permission editor (`FileAclSet`, strictly blocking OS system folders).
  - **Terminal**: Explicit `cwd` tracking, `env` overrides, non-interactive `ScriptRun` with timeout + job cancellation + execution logs.
  - **Processes & Services**: Enrich `ProcessList` with parent PID (`ppid` tree), exe path, owner, start time, and critical Windows PID blocklist (`csrss`, `lsass`, `smss`, `services`, `wininit`). Enrich `ServiceList`/`ServiceAction` with startup type (`Automatic`/`Manual`/`Disabled`), description, recovery (`qfailure`), service event logs, and strict admin-only enforcement.
- **Tests**: Add `tests/test-phase2-files-proc-svc.js`.

## Phase 3 — Remote Desktop & Session Manager
- **Backend + Agent**: Add multi-monitor enumeration (`DesktopMonitors`) and `monitor_index` target switching on `AppStreamStart` / `_capture_desktop_image`. Add explicit `DesktopAction` `disconnect_session` (`tsdiscon`) alongside confirmed `terminate_session`, plus `/api/v1/sessions/:machineId/*` inspection covering active RDP sessions, firewall rule check, NLA (`UserAuthentication`) status, and clear Windows Home edition limitation notice.
- **Tests**: Verify multi-monitor capture & session manager endpoints.

## Phase 4 — Monitoring, Hardware & Network/Firewall Manager
- **Backend + Agent (`services/core/windows-infra-routes.js`)**:
  - **Monitoring & Hardware**: Collect CPU/RAM/disk %, available bytes, network interface up/down Mbps, uptime, boot time, edition/build, CPU/GPU/hardware model, disk health, battery, thermal (where WMI/ACPI drivers expose it). Maintain historical metrics ring buffer (`db.telemetryHistory`), configurable alert thresholds, and transparent weighted health score.
  - **Network & Firewall**: Enumerate adapters, IP/DNS/gateway/routes, ping probe, TCP port check, approved public IP query, netstat active sockets, and Windows Defender Firewall status + authorized rule add/toggle/delete (`/api/v1/network/*`, `/api/v1/firewall/*`).
- **Tests**: Add `tests/test-phase4-monitoring-network.js`.

## Phase 5 — Security Center, Registry Manager & Event Viewer
- **Backend + Agent (`services/core/windows-security-routes.js`)**:
  - **Security Center**: Query Windows Defender (`Get-MpComputerStatus`), Firewall profiles, Windows Update summary, local users & groups (never passwords!), NTFS audit checks, Event ID `4624`/`4625` login history, cert store summary (`LocalMachine\My`), agent SHA-256 verification.
  - **Registry Manager**: Safe browse/read (`HKLM`/`HKCU`), value/type inspection, `.reg`/JSON export, automatic pre-edit backup snapshot, before/after diff, restore, and blocklist protecting `HKLM\SAM`, `HKLM\SECURITY`, and `LSA` keys with mandatory `confirm: true`.
  - **Event Viewer**: Query `Application`, `System`, `Security`, `Setup`, and `Microsoft-Windows-PowerShell/Operational` logs with date/eventId/level/text filtering, CSV/JSON export, and error/crash summaries.
- **Tests**: Add `tests/test-phase5-security-reg-eventlog.js`.

## Phase 6 — Windows Update & Backup/Restore Manager
- **Backend + Agent (`services/core/windows-update-backup-routes.js`)**:
  - **Windows Update**: Detect installed (`Get-HotFix`), available/pending updates (`Microsoft.Update.Session` COM), history, authorized update install + progress, maintenance windows, and confirmed reboot schedule (never spoof OS UI).
  - **Backup & Restore**: Host selective file/directory/config ZIP backups with SHA-256 verification, retention cleanup, download ticket, and confirmed restore without overwriting user data blindly.
- **Tests**: Add `tests/test-phase6-update-backup.js`.

## Phase 7 — Admin Maintenance Mode Polish & Automation Engine
- **Backend + Agent**: Already verified Admin Maintenance Mode (`MaintenanceManager`) integrated cleanly with a **Windows Automation Engine** (`/api/v1/automation/*`): Windows Scheduled Tasks inspection/sync + recurring CyberVPS automation rules (service health watchdog, disk-space threshold trigger, backup/update/maintenance triggers) with timeout/execution limits, run logs, and job cancellation.
- **Tests**: Expand verification with `tests/test-phase7-automation.js`.

## Phase 8 — Multi-Device Fleet Management (1,000+ Scale)
- **Backend (`services/core/fleet-manager.js`)**: Add device groups, custom tags, server-side search/filter & cursor/page pagination (`GET /api/v1/fleet/devices?page=1&limit=50&q=...&group=...&tag=...`), group policies, and bounded-concurrency bulk action queue (`concurrency: 10`).
- **Tests**: Benchmark/test pagination, filtering, tags/groups across 1,000+ synthetic device records in `tests/test-phase8-fleet-scale.js`.

## Phase 9 — Agent Lifecycle, Signed OTA Rollback & Diagnostics Bundle
- **Backend + Agent**: Extend OTA engine with prior-version snapshot retention & `/api/v1/fleet/ota-rollback`, verifiable release signature/SHA-256 gate, and downloadable host diagnostic bundle (`/api/v1/agents/:id/diagnostics-bundle`).
- **Tests**: Verify OTA rollback & diagnostic bundle export.

## Phase 10 — Dashboard 23-Navigation Consolidation, API Docs & Final Security Audit
- **Frontend (`apps/dashboard/`)**: Organize navigation cleanly into the 23 requested Windows Platform views (`Overview`, `Remote Desktop`, `Session Manager`, `File Manager`, `Terminal`, `Applications`, `Processes`, `Services`, `System Monitoring`, `Hardware`, `Network`, `Firewall`, `Security Center`, `Registry Manager`, `Event Viewer`, `Windows Update`, `Backup & Restore`, `Maintenance Mode`, `Automation`, `Fleet Management`, `Agent Management`, `Audit Logs`, `Settings`) while preserving backwards-compatible route aliases for existing tabs (`machines`, `infra`, `backends`, `hosting`, `doctor`, `integrations`) via unified sub-navigation or tabs so zero tests or workflows break!
- **Docs & Full Test Run**: Update `docs/API.md` & `api/openapi-spec.json`, run all JS/Python/HTML parity/CI checks cleanly.
