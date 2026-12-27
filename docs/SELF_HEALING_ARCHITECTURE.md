# Self-Healing Architecture (Phase 13)

Implemented across `installers/windows/CyberVPS-Setup.cs` (`--repair`), `services/core/resilience-engine.js` (`POST /api/v1/resilience/:id/repair`), and `agent/universal-agent.py` (`_reconcile_shadow_mirror`, `handle_repair_agent`).

## How Authorized Self-Healing Works
1. **Service-Manager Restarts**: Windows installations configure native Scheduled Task / service recovery (`RestartCount = 3`, `RestartInterval = 1m`) rather than watchdog loops that respawn outside OS service control.
2. **Canonical State Reconciliation**: `_reconcile_shadow_mirror` restricts its scope strictly to ensuring `config.json` and runtime directories (`run/`, `logs/`) exist intact inside the canonical directory, without fetching unsigned scripts from GitHub or cloning into secondary locations.
3. **Explicit Dashboard Repair (`POST /api/v1/resilience/:id/repair`)**: Dispatches `RepairAgent` (`source: "canonical"`, `re_apply_acl: true`) to validate canonical runtime files, re-apply restrictive ACLs, log a `tamper_and_uninstall_events` audit entry, and restore service health.
4. **Installer Repair Mode (`CyberVPS-Setup-x64.exe --repair`)**: Re-extracts the embedded verified agent runtime into the canonical directory while preserving the enrolled `machine_id` and existing DPAPI-sealed configuration (verified end-to-end in `verify_installers.ps1`).
