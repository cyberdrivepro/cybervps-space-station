# Optional Elevation & Standard-Mode Fallback (Phases 16 & 17)

Implemented in `installers/windows/CyberVPS-Setup.cs` (`OnElevateClick`, `ElevateAndRerun`) and verified by `tests/test-uac-fallback-and-blackout-security.js`.

## Behavior Matrix
| Scenario | Behavior |
| :--- | :--- |
| User clicks **`YES — INSTALL & CONNECT`** | No automatic UAC popup; installs to `%LocalAppData%\CyberVPS`, registers `HKCU\...\Run` and `Uninstall\CyberVPSAgent`, connects in Standard Mode. |
| User clicks **`Enable Admin Features`** and approves UAC | Elevated worker (`--upgrade-from-user --admin`) deploys to `%ProgramData%\CyberVPS`, preserves existing `machine_id`, registers `CyberVPSAgent` Scheduled Task (`NT AUTHORITY\SYSTEM`), starts machine service, and calls `/api/v1/installer/handover`. |
| User cancels UAC (`Win32Exception 1223`) | Reports cancellation cleanly (`"Administrator elevation cancelled. Standard Mode remains active."`), preserves working standard installation, does NOT uninstall or loop UAC prompts. |
| CLI launch without `--user` or `--admin` | Attempts `ElevateAndRerun`; on `1223` (`ERROR_CANCELLED`), automatically falls back to `PerformInstall(false)`. |
