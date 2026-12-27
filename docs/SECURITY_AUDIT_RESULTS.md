# CyberVPS Phase 11 — Security Audit Results

**Target:** Control Plane (`services/server.js`, `services/core/*`) & Windows Agent (`agent/universal-agent.py`)

---

## 1. Security Control Verification Matrix

| Security Control | Status | Verification Summary |
|---|---|---|
| Per-Device Command HMAC Authentication | **PASS — Verified** | `WindowsPlatformCore.ensureDeviceSecret()` assigns unique 32-byte hex `command_secret` per host in `AuthAck`; `signCommand(cmd, machineId)` signs with `sig_scope='device'`. |
| Atomic Persistent Replay Protection | **PASS — Verified** | Agent writes seen nonces atomically (`seen_nonces.json.tmp` + `os.replace`) under `_nonce_lock`. Tested across full agent restart (`test-phase11-e2e-security-perf.js` Check 11): replayed nonce rejected after restart. |
| Timestamp Window & Unsigned Rejection | **PASS — Verified** | Commands older than 300s rejected; unsigned or tampered-HMAC commands fail closed when per-device `command_secret` or `CYBERVPS_STRICT_COMMAND_AUTH=1` is active. |
| Windows DPAPI Credential Sealing + NTFS ACLs | **PASS — Verified** | `command_secret` encrypted via Win32 `CryptProtectData` (`command_secret_dpapi`) with zero cleartext on Windows disk; `icacls` restricts `config.json` to `SYSTEM`, `Administrators`, and current user. |
| Path Traversal, Symlink & Reparse-Point Guard | **PASS — Verified** | `isProtectedWindowsPath` & `_is_maintenance_safe_path` block `..`, UNC/NT device paths, Windows protected directories (`Windows`, `Program Files`, `Boot`, `Recovery`), resolve `os.path.realpath()`, and reject `FILE_ATTRIBUTE_REPARSE_POINT` (`0x400`). Backup restore enforces `os.path.commonpath` and blocks zip symlink modes (`0o120000`). |
| Critical Service & Registry Protection | **PASS — Verified** | Disabling `EventLog`, `CyberVPSAgent`, `RpcSs`, `WinDefend`, etc. blocked with HTTP 403. Registry writes/restores to `HKLM\SAM`, `HKLM\SECURITY`, `LSA`, `CyberVPSAgent`, `IFEO`, `KnownDLLs` blocked with HTTP 403. |
| Command & Argument Validation | **PASS — Verified** | Regex allowlists enforced on `package_id` (`AppPackageAction`), `service_name` (`ServiceConfigSet`), firewall rule `name` (`FirewallRuleManage`), host/port bounds (`NetworkPortCheck`), and safe event log names (`EventLogQuery`). |
| Token De-Elevation & Privilege Isolation | **PASS — Verified** | Verified via `test-agent-security.py`: Standard terminal profile enforces Medium Integrity (`0x2000`, `Elevated=False`); elevated `admin` profile fails closed under unprivileged user. |
| RBAC & Fail-Closed HTTP Auth | **PASS — Verified** | Verified via `[TEST 61]` & `[TEST 63]`: Deny-by-default auth, no hardcoded pairing secret fallback, auth rate limiter (5/min + backoff), read-only viewer role denied mutating/platform routes (`403`). |
| TLS / mTLS Enforcement | **PARTIAL — Partially verified** | Native `https.createServer` + `CYBERVPS_MTLS_CA` / `CYBERVPS_MTLS_REQUIRE=true` supported and syntactically active when cert env vars are configured; live CA certificate handshake **NOT TESTED** in local suite (local loopback uses HTTP unless configured). |
| Git Secrets Hygiene (Gitleaks) | **PASS — Verified** | Ephemeral runtime test tokens (`crypto.randomBytes`) verified clean against Gitleaks on `main`. |
