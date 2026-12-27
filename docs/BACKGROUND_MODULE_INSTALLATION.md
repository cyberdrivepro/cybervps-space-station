# Background Module Installation (Phases 16–18)

After the pre-bundled minimal agent initializes and verifies Control Plane health, `RunProtectedInstallWorker` (`installers/windows/CyberVPS-Setup.cs`) processes optional module verification asynchronously and reports module states to `background_module_states` (`migrations/006_installer_lifecycle.sql`) and `install-tx.json`.

## Tracked Modules
- `core_agent`
- `connectivity_engine`
- `terminal_conpty`
- `file_manager`
- `remote_desktop`
- `hardware_diag`
- `recovery_module`

## Rules
- Never blocks initial UI feedback or fast-path standard-mode connection.
- Reports explicit partial failure (`Partially Installed` via `deriveConnectionStatusLabel` when any module records `status: "failed"`).
- Does not download or execute unverified unsigned third-party payloads during quiet background installation.
