# Failover Architecture (Phase 12)

CyberVPS failover operates at both the Python host agent reconnect loop (`agent/universal-agent.py`) and the control-plane route orchestrator (`services/core/connectivity-engine.js`).

## Design Principles
1. **Explicit Multi-URL Failover List**: `config.json` maintains `server_urls` (primary URL plus secondary/backup URLs). On WebSocket disconnect or HTTP heartbeat timeout, the agent iterates configured healthy endpoints with exponential jitter backoff.
2. **Control-Plane Failover API**: `POST /api/v1/connectivity/:id/failover` updates persisted `connectionRoutes` state (`migrations/005_connectivity_resilience.sql` `connection_routes`), increments `reconnect_count`, timestamps `last_failover_at`, and records a `warning` audit event.
3. **Fail-Closed Validation**: Requesting failover to any path with `healthy === false` returns `409 Conflict` instead of silently binding to a dead transport.
4. **HA Cluster Peer Fallback**: When cluster peers are registered, healthy standby nodes surface under `path_4_backup_control_plane`.
