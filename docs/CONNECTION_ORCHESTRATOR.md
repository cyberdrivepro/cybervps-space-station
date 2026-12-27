# 4-Path Connection Orchestrator & Four-Path Connectivity

Implemented in `services/core/connectivity-engine.js` (`buildFourPathMatrix`) and exposed to the dashboard **Connectivity & SSH** panel (`apps/dashboard/src/modules/connectivity-resilience-views.js`).

## Four Ranked Ingress/Control Paths
1. **`path_1_direct_vpn`** (`Priority 1`): Private mesh VPN endpoint (`m.virtual_ip` via WireGuard/Tailscale/Headscale when provisioned).
2. **`path_2_primary_relay`** (`Priority 2`): Active outbound authenticated WebSocket relay (`ws://` / `wss://` `/api/v1/relay/connect`).
3. **`path_3_secondary_relay`** (`Priority 3`): Secondary independent relay configured via `CYBERVPS_SECONDARY_RELAY`.
4. **`path_4_backup_control_plane`** (`Priority 4`): Backup/standby control plane configured via `CYBERVPS_BACKUP_CONTROL_PLANE` or registered cluster peer.

## Health & Selection Behavior
- Each path reports real health booleans (`healthy`), measured RTT (`latency_ms`), and packet loss (`packet_loss_pct` = `100` when offline/unconfigured — never synthetic 0ms/100% uptime values).
- **HTTP Routes**:
  - `GET /api/v1/connectivity/:id/routes` — returns the 4-path matrix, `active_route_id`, `reconnect_count`, and `last_failover_at`.
  - `POST /api/v1/connectivity/:id/failover` — switches `forced_route_id` to an explicitly requested healthy path or auto-selects the next healthy candidate; rejects switching to an offline/unconfigured path with HTTP `409 Conflict`.
  - `GET /api/v1/connectivity/:id/diagnostics` — combines the orchestrator path matrix with live agent `NetworkConnectivityDiag` (DNS resolution timing + active network interfaces).
