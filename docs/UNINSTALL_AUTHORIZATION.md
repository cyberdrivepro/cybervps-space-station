# Managed Uninstall Authorization (Phase 13)

Implemented in `services/core/resilience-engine.js` and `migrations/005_connectivity_resilience.sql` (`tamper_and_uninstall_events`).

## Purpose
Protects enrolled endpoints against accidental or unauthorized agent removal by unprivileged users while always honoring explicit administrator uninstall authority.

## Single-Use Token Protocol
1. **Token Issuance (`POST /api/v1/resilience/:id/uninstall-token`)**:
   - Admin-only endpoint (blocked with `403` for `viewer` tokens and `401` when unauthenticated).
   - Mints a 5-minute TTL, single-use HMAC-SHA256 token (`cvps_uninst_<expHex>_<nonce>_<sig>`) bound to `machine_id`.
   - Persists issuance metadata and logs an `uninstall_token_issued` warning event.
2. **Authorized Uninstall Dispatch (`POST /api/v1/resilience/:id/uninstall`)**:
   - Requires BOTH `"confirm": true` (`400` if missing) and an unused, unexpired, matching `"uninstall_token"` (`403` on forgery, expiry, machine mismatch, or replay).
   - Marks the token `used = true` immediately upon validation to prevent replay.
   - Dispatches `UninstallAgent` (`authorized: true`) to the enrolled host agent and records `authorized_uninstall` in tamper/audit logs.
   - Local Windows Control Panel / `CyberVPS-Setup-x64.exe --uninstall` / `msiexec /x` standard uninstall workflows remain available to Windows Administrators.
