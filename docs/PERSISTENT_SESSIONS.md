# Persistent, Idempotent Background Sessions & Jobs (Phase 12)

Implemented in `services/core/connectivity-engine.js` (`/api/v1/jobs*`) and `migrations/005_connectivity_resilience.sql` (`persistent_jobs`).

## Lifecycle Guarantees
1. **Idempotency Key Deduplication**: `POST /api/v1/jobs` accepts an optional `idempotency_key`. Re-submitting the same `(machine_id, idempotency_key)` returns `{ ok: true, deduplicated: true, job }` pointing to the original record without launching a second remote execution.
2. **Expiration Fence**: Each job carries `expires_at` (derived from `ttl_sec`, bounded 10–86400s, or explicit ISO timestamp). If `expires_at <= now` at dispatch time, execution is aborted prior to agent RPC with HTTP `410 Gone` and `status: "expired"`.
3. **Disconnected Session Reattach**:
   - Dispatched jobs run under background agent execution (`ScriptRun` with `background: true`), recording `agent_job_id`, `pid`, and `expires_at`.
   - Operators or UI panels recovering from browser disconnects call `GET /api/v1/jobs/:id/attach` to fetch updated status, exit code, and `output_tail` (up to 16 KB) from the agent (`ScriptStatus`).
   - State is persisted in `persistent_jobs` and JSON state snapshots so job history survives control-plane restarts.
