# Advanced SSH Manager (Phase 12)

Implemented across `services/core/connectivity-engine.js`, `migrations/005_connectivity_resilience.sql` (`ssh_profiles`, `ssh_known_hosts`), and `agent/universal-agent.py` (`handle_ssh_client_action`).

## Key Capabilities
1. **Encrypted Credential Storage**: Private keys and passphrases submitted via `POST /api/v1/ssh/profiles` are encrypted at rest with AES-256-GCM (`encryptSecretAtRest`) using the server master secret. Only SHA-256 public fingerprints (`key_fingerprint: "SHA256:..."`) and metadata are returned to browser clients (`sanitizeProfileOut`). Ciphertext and plaintext secrets are never serialized to REST responses.
2. **Known-Hosts Pinning (TOFU) & Mismatch Blocking**:
   - `POST /api/v1/ssh/host-key/probe` executes `ssh-keyscan` via the enrolled agent (`SshClientAction`).
   - `POST /api/v1/ssh/known-hosts/verify` pins unseen `(host, port)` fingerprints on first use (`status: "pinned_tofu"`).
   - If a previously trusted host key changes without `"confirm_change": true`, the endpoint blocks verification with HTTP `409 Conflict` and writes a `critical` entry (`ssh_host_key_mismatch`) to the audit log.
3. **SSH Command, SFTP Directory Listing & Forwarded Tunnels**:
   - `POST /api/v1/ssh/execute` and `POST /api/v1/ssh/sftp` dispatch non-interactive SSH/SFTP commands through the agent using `BatchMode=yes` and strict host argument validation.
   - `GET/POST /api/v1/ssh/tunnels` and `DELETE /api/v1/ssh/tunnels/:id` track local port-forwarding session metadata (`local_port`, `remote_host`, `remote_port`) linked to profiles.
4. **RBAC**: All `/api/v1/ssh/*` routes reject unauthenticated callers (`401`) and `viewer` role sessions (`403`).
