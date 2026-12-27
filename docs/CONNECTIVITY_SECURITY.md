# Connectivity Security Controls (Phase 12)

1. **Deny-by-Default Routing & RBAC**:
   - All `/api/v1/connectivity/*`, `/api/v1/openssh/*`, `/api/v1/winrm/*`, `/api/v1/ssh/*`, and `/api/v1/jobs*` endpoints require valid bearer authentication (`401` otherwise).
   - Destructive/privileged surfaces (`/api/v1/ssh/`, `/api/v1/winrm/`, `/api/v1/jobs`) are blocked for `viewer` role tokens (`403 Forbidden`) via `isViewerDeniedRequest` in `services/server.js`.
2. **At-Rest Encryption & Secret Zero-Exposure**:
   - SSH private keys and passwords are encrypted with AES-256-GCM (`encryptSecretAtRest`) before storage in memory/SQLite and are stripped from API responses (`sanitizeProfileOut`).
   - Windows agent `command_secret` is sealed with Windows DPAPI and protected with restrictive NTFS ACLs (`BUILTIN\Administrators`, `NT AUTHORITY\SYSTEM`, owner).
3. **TOFU Known-Hosts Enforcement**: Unrecognized host key changes return `409 Conflict` until explicitly acknowledged with `"confirm_change": true`.
4. **Input & Command Injection Guards**:
   - `handle_winrm_exec` validates target hostnames against shell metacharacters (`;`, `&`, `|`, `` ` ``, `$`, spaces).
   - `handle_ssh_client_action` executes non-interactively with `BatchMode=yes` and validated host/port inputs.
5. **Audit Trail**: Profile writes, host-key mismatches, failovers, WinRM executions, and persistent jobs emit structured entries to the server audit log (`logAudit`).
