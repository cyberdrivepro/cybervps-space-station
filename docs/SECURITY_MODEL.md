# CyberVPS Windows Agent Platform — Security Model

## 1. Zero-Trust Control Plane Auth & Authorization
- **No Hardcoded Defaults**: On first boot without env overrides, `services/core/pairing-key.js` generates random cryptographically strong `.pairing.key`, `.enrollment.token`, and `.admin.password` (`0600` permissions) under `CYBERVPS_DATA_DIR` / `~/.cybervps`.
- **Fail-Closed Route Guard (`services/server.js`)**: `PUBLIC_API_ALLOWLIST` enumerates only explicitly public endpoints (`/health`, `/healthz`, `/api/v1/auth/login`, `/api/v1/maintenance/public-status`, etc.). Every other `/api/v1/*` and `/metrics` route enforces `requireAdminAuth(req, res)`.
- **Role-Based Access Control (`isViewerDeniedRequest`)**:
  - `admin` / `operator`: Authorized control plane operations (note: sensitive OS admin actions like `terminate_session`, service/registry/firewall edits enforce explicit confirmation flags + server-side logging).
  - `viewer`: Read-only role strictly denied (`403 Forbidden`) on mutations, file reads/writes, terminal sessions, remote desktop, vault, cyber-control, and maintenance controls.
  - `enrollment_token`: Strictly scoped to agent registration; rejected (`403`) on client/admin HTTP routes.
- **Brute-Force & REST Rate Limiting**: `SlidingWindowRateLimiter` protects login/token minters (5 attempts/min + exponential backoff -> `429 Retry-After`) and public REST routes (`300 req/min`).

## 2. Transport, WebSockets & Replay Protection
- **CSWSH & CSRF Origin Verification**: `/api/v1/terminal/stream`, `/api/v1/apps/stream`, `/api/v1/desktop/stream`, `/api/v1/cyber-control/:id/websockify`, and mutating Maintenance routes verify `Origin` against the explicit trusted allowlist (`cyberdrivepro.github.io`, server host, `localhost`, `127.0.0.1`, `ALLOWED_ORIGINS`, configured tunnel/domains).
- **Single-Use Stream Tokens**: Direct pairing keys are rejected (`401`) on WebSocket streams; browsers must mint short-lived 60s single-use tokens (`POST /api/v1/terminal/token`, `/api/v1/apps/stream/token`, `/api/v1/cyber-control/:id/vnc/ws-token`).
- **TLS / Optional mTLS**: Reverse proxy TLS termination (Caddy/Nginx/Cloudflare/Fly/Render) + optional direct Node TLS/mTLS (`CYBERVPS_TLS_CERT`, `CYBERVPS_TLS_KEY`, `CYBERVPS_MTLS_CA`) for direct agent-to-control-plane connections.
- **Command Request ID & Replay Protection**: Every agent RPC carries unique `request_id`, `correlation_id`, and timestamp/nonce check (implemented/hardened in Phase 1).

## 3. Windows Host Execution Safety
- **Session 0 Isolation Respect**: Service/background processes never blindly inject into desktop Session 0; interactive GUI launches target active console/RDP sessions via `WTSEnumerateSessionsW` / `WTSQueryUserToken` / session tokens cleanly.
- **ConPTY Token De-Elevation**: Standard terminal profile strips privileges to Medium Integrity (`SECURITY_MANDATORY_MEDIUM_RID = 0x2000`) and verifies `TokenElevation == False`; elevated `admin` profile fails closed when the host agent lacks elevation.
- **Critical Protections**:
  - Critical OS root paths (`C:\`, `C:\Windows`, `/etc`, `/`, etc.) rejected across File Manager, Registry Manager, and Maintenance ACL protection.
  - CyberVPS Agent PID & critical OS processes protected against `ProcessKill`.
  - Registry critical hives (`HKLM\SAM`, `HKLM\SECURITY`, `LSA`) protected; pre-edit backups taken automatically.
  - Passwords are NEVER collected, stored, or displayed in Security Center / Account Inventory.
  - External Cyber Control API tokens stay server-side only and are never exposed in browser URLs or static code.

## 4. Secret-Redacting Audit Trail
`AuditService` (`services/core/audit-service.js`) strips `pairing_key`, `token`, `ticket`, `password`, `Bearer ...`, `cvps_*`, and private keys before logging to stdout or persistent storage.
