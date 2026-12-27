# Seamless Standard-to-Admin Agent Handover Protocol (Phases 16 & 17)

When a standard-user installation is already connected and an administrator subsequently approves elevated installation (`Enable Admin Features` / `--upgrade-from-user`), CyberVPS prevents duplicate device entries and dual running daemons via `POST /api/v1/installer/handover` (`services/core/installer-engine.js`) and `InstallerHandoverStepDown` (`agent/universal-agent.py`).

## Transition Steps
1. **Identity Preservation**: `ResolveOrPreserveMachineId` reads `machine_id` from `%LocalAppData%\CyberVPS\config.json` before configuring `%ProgramData%\CyberVPS\config.json`, preserving the exact same `machine_id`.
2. **Service Registration & Startup**: The elevated worker registers `CyberVPSAgent` Scheduled Task (`--mode admin`) and starts the administrator-mode process.
3. **Control Plane Authorization (`POST /api/v1/installer/handover`)**:
   - Verifies caller credential (`admin` or valid `bootstrap_ticket` / `enrollment_token`).
   - Updates machine record (`install_scope = "admin"`, `is_elevated = true`).
   - When `service_verified === true` and the node is online, dispatches `InstallerHandoverStepDown` to the active connection.
4. **Safe Step-Down (`handle_installer_handover_stepdown`)**: If running non-elevated, the previous standard-user instance yields (`os._exit(0)` after a short grace tick); elevated instances ignore redundant step-downs.
5. **Failure Isolation**: If UAC is declined (`1223`) or elevated setup fails, `handover` is never called and the standard-user agent stays online uninterrupted.
