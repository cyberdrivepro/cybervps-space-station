# Dashboard 3.0 Frontend-to-API Route Mapping

All existing backend contracts are preserved without renames or breaking changes.

| Dashboard 3.0 Surface | Existing Reused Backend Endpoints | Notes |
| :--- | :--- | :--- |
| Overview & Fleet Table | `GET /api/v1/machines`, `GET /api/v1/fleet/devices`, `GET /api/v1/bridge/mappings`, `GET /api/v1/vpn/network` | Supports server-side `os`, `status`, `group`, `tag`, `page`, `limit` queries on `/api/v1/fleet/devices` |
| Multi-PC Fleet Wall | `GET /api/v1/fleet/wall?limit=16` | Live OS, CPU/RAM & route summary |
| Unified Device Workspace | `GET /api/v1/hardware/:id/deep`, `GET /api/v1/connectivity/:id/routes`, `GET /api/v1/resilience/:id/status` | Tabbed on-demand fetching per active tab only |
| Connection & SSH Center | `GET /api/v1/connectivity/:id/protocols`, `POST /api/v1/connectivity/:id/failover`, `/api/v1/ssh/profiles*`, `/api/v1/ssh/known-hosts*` | Zero private keys returned to browser |
| Jobs Center | `GET /api/v1/jobs`, `GET /api/v1/jobs/:id/attach`, `GET /api/v1/installer/status` | Idempotent attach without re-dispatching jobs |
| Installer Center | `GET /api/v1/installer/releases`, `GET /api/v1/installer/status`, `GET/POST /api/v1/installer/codes`, `POST /api/v1/installer/generate` | Zero permanent secrets in generated installers |
| AI Remote Copilot | `POST /api/v1/copilot/diagnose`, `GET /api/v1/copilot/reports` | Read-only diagnostics + approval-gated preview scripts |
| Admin Maintenance & Security | `/api/v1/maintenance/*`, `/api/v1/security/blackout/*`, `/api/v1/resilience/:id/verify-integrity|uninstall-token` | Audited + confirmation prompts |
