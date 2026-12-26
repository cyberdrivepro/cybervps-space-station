# CyberVPS Space Station — Current Architecture Baseline

Generated from direct inspection of `C:\Users\Suraj\.gemini\antigravity\scratch\cybervps-space-station`.

---

## 1. High-Level Topology

```text
Browser Dashboard (index.html / apps/dashboard/index.html, built via scripts/build-dashboard.js)
   │  HTTPS REST + SSE + WebSockets (CSWSH Origin-checked, single-use WS tokens)
   ▼
Control Plane (services/server.js, Node.js >= 22)
   ├── Core Managers (services/core/*.js): CyberControl, Maintenance, Bridge, Mesh, Fleet,
   │   FileManager, TerminalManager, AppManager, Doctor, PathOwnership, InfrastructureIntel,
   │   CanaryRollout, VaultProvider, AuditService, PairingKeyProvisioning
   ├── Storage Layer (services/storage/*.js): StorageManager -> PostgresAdapter | SQLiteAdapter (node:sqlite WAL) | DurableFileAdapter
   │   + Atomic operational snapshot (data/server-state.json)
   ├── Adapters (services/adapters/*.js): 17 open-source integration engines (3 deprecated optional)
   └── WebSocket Relay (/api/v1/relay/connect) & HTTP Polling Fallback (/api/v1/relay/event, /poll)
          │
          ▼
Host Agent (agent/universal-agent.py, zero-dependency Python 3) + Ghost Bridge / Watchdog
   ├── Installers: install.ps1 (root), installers/windows/CyberVPS-Setup.cs -> 3 EXEs,
   │   installers/windows/generate-msi.ps1 -> CyberVPS-Host-Agent-x64.msi
   ├── CLIs: bin/cybervps (Node), bin/cybervps.ps1 (PowerShell), bin/cybervps.py (Python)
   └── Windows Subsystems: ConPTY, GDI+ capture + 64px tile diff, SendInput, Win32 token de-elevation (0x2000),
       WMI/qwinsta/WTS session probe, File ACL backup/restore, Obsidian Pillar
```

Note: **No `server.cpp` exists in this repository.** The production runtime is exclusively `services/server.js` (Node.js >= 22) and `agent/universal-agent.py` (Python 3). An experimental Rust workspace directory referenced historically is not in the live runtime path.

---

## 2. Core Components Verified on Disk

### Backend Control Plane (`services/`)
- **Entrypoint (`services/server.js`)**: Monolithic HTTP/HTTPS + WebSocket router (`wssRelay`, `wssTerminal`, `wssAppStream`, `wssCyberControl`), deny-by-default `PUBLIC_API_ALLOWLIST`, `requireAdminAuth` fail-closed guard, `isViewerDeniedRequest` read-only RBAC guard, `SlidingWindowRateLimiter`, and `server.on('upgrade')` dispatcher.
- **Modular Core Services (`services/core/`)**:
  - `cyber-control-manager.js` & `cyber-control-routes.js`: External Cyber Control API + native agent proxy (`/api/v1/cyber-control/:id/*`) and `/websockify` WS bridge.
  - `maintenance-manager.js` & `maintenance-routes.js`: Admin Maintenance Mode (`/maintenance`, `/api/v1/maintenance/*`), 1s scheduler, startup reconciliation, reconnect recovery.
  - `vault-provider.js`: AES-256-GCM secret vault (`~/.cybervps/.vault.master.key`) + SOPS/age optional wrapper + TOTP helpers.
  - `pairing-key.js`: First-boot random `0600` `.pairing.key`, `.enrollment.token`, `.admin.password` under `CYBERVPS_DATA_DIR` / `~/.cybervps`.
  - `audit-service.js`: Secret-redacting structured audit logger backed by DB/ring-buffer.
  - `canary-rollout-manager.js`, `fleet-manager.js`, `bridge-manager.js`, `mesh-manager.js`, `file-manager.js`, `terminal-manager.js`, `app-manager.js`, `doctor-service.js`, `path-ownership-engine.js`, `resource-reconciliation.js`, `infrastructure-intel.js`.
- **Database & Migrations (`services/storage/`, `migrations/`)**:
  - `migrations/001_initial_schema.sql`: `machines`, `enrollment_tokens`, `bridge_mappings`, `tunnels`, `backends`, `audit_events`, `plugins`, `sessions`.
  - `migrations/002_cluster_and_recovery.sql`: `cluster_nodes`, `recovery_profiles`, `recovery_tickets`, `cluster_manifests`.
  - `migrations/003_path_ownership_registry.sql`: `path_ownership_registry`, `path_conflicts`, `resource_movement_history`, `infrastructure_attributes`.
  - Storage selection priority: PostgreSQL (`DATABASE_URL`) -> native `node:sqlite` (`WAL`) -> `DurableFileAdapter`, alongside `server-state.json`.

### Host Agent (`agent/`) & CLIs (`bin/`)
- `agent/universal-agent.py`: Pure-Python agent with `ConPTYTerminal` + `ConPTYProcWrapper`, `RelayWebSocket` client, `CyberVPSAgent` RPC dispatcher, Win32 token integrity restriction (`0x2000`), GDI+ capture with cursor drawing & 64px tile-band hashing, SMBIOS recovery, Obsidian Pillar integrity checks, and Maintenance Mode ACL/session handlers.
- `agent/supervisor/self_healer.py` & `agent/ghost-bridge.ps1`: Watchdog and fallback PS bridge.
- `bin/cybervps`, `bin/cybervps.ps1`, `bin/cybervps.py`: Local management CLIs for status, logs, start/stop, port bridges, security controls, and doctor diagnostics.

### Windows Installers (`install.ps1`, `installers/windows/`)
- `install.ps1`: PowerShell zero-prompt installer with portable Python 3.12 SHA-256 verification, `cybervps://` URI handler registration, and Scheduled Task (`CyberVPSAgent`) or HKCU `Run` registration.
- `installers/windows/CyberVPS-Setup.cs`: Dual-mode C# setup (`CyberVPS-Setup-x64.exe`, `CyberVPS-Setup-Admin-x64.exe`, `CyberVPS-Setup-User-x64.exe`) handling UAC elevation & `ERROR_CANCELLED (1223)` per-user fallback.
- `installers/windows/generate-msi.ps1`: Windows Installer COM API `.msi` builder (`dist/windows/CyberVPS-Host-Agent-x64.msi`), currently executing a minimal CustomAction stub.

### Frontend (`apps/dashboard/`)
- Modular JS under `apps/dashboard/src/core/` (`state.js`, `api-client.js`, `router.js`, `theme.js`) and `apps/dashboard/src/modules/` bundled into byte-identical `apps/dashboard/index.html` and `index.html` via `scripts/build-dashboard.js`.
- Currently renders 23 `<div id="view-*" class="view-panel">` views verified by `tests/check_html_divs.js`.
