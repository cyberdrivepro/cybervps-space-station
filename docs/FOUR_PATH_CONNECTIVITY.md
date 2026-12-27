# Four-Path Connectivity Matrix (Phase 13)

To ensure resilient enterprise connectivity without covert techniques, CyberVPS tracks four explicit network ingress/control paths per node in `services/core/connectivity-engine.js` (`buildFourPathMatrix`):

1. **Path 01 (`path_1_direct_vpn`)**: Private mesh VPN (WireGuard `10.77.0.0/24` / Tailscale / Headscale) when `virtual_ip` and healthy route probes are present.
2. **Path 02 (`path_2_primary_relay`)**: Primary authenticated outbound WebSocket relay (`/api/v1/relay/connect`).
3. **Path 03 (`path_3_secondary_relay`)**: Secondary independent relay configured via `CYBERVPS_SECONDARY_RELAY`.
4. **Path 04 (`path_4_backup_control_plane`)**: Backup control plane configured via `CYBERVPS_BACKUP_CONTROL_PLANE` or registered cluster HA peer.

All path transitions (`POST /api/v1/connectivity/:id/failover`) validate path health before switching and persist route state in `connection_routes` (`migrations/005_connectivity_resilience.sql`). See also `docs/CONNECTION_ORCHESTRATOR.md`.
