# Windows Defender & SmartScreen Compatibility Architecture (Phase 14)

CyberVPS Space Station enforces strict Microsoft Defender hygiene across `CyberVPS-Setup.cs`, `install.ps1`, `scripts/install-agent.ps1`, `agent/universal-agent.py`, and the MSI packaging pipeline.

## Behavioral Triggers Eliminated
1. **Removed Covert Multi-Directory Cloning**: `PerformInstall` in `installers/windows/CyberVPS-Setup.cs` no longer calls `SetupShadowMirror()`. `_reconcile_shadow_mirror()` in `agent/universal-agent.py` strictly maintains the single canonical install directory without copying binaries across `%APPDATA%`/`%LOCALAPPDATA%` or polling GitHub raw URLs silently.
2. **Removed `.vbs` / `WScript.Shell` Persistence**: `install.ps1` and `scripts/install-agent.ps1` no longer generate hidden `.vbs` launcher scripts or inject `wscript.exe //B` entries into `HKCU\...\Run`. Autostart relies on standard Windows Scheduled Tasks (`Register-ScheduledTask` / `schtasks.exe`) or standard service configuration.
3. **Never Modifies Microsoft Defender**: No script or binary ever calls `Add-MpPreference`, disables real-time monitoring, or mutates SmartScreen settings.
4. **PE Publisher Metadata**: All compiled `.exe` binaries (`CyberVPS-Setup-x64.exe`, `CyberVPS-Setup-Admin-x64.exe`, `CyberVPS-Setup-User-x64.exe`) embed `AssemblyTitle`, `AssemblyDescription`, `AssemblyCompany` (`CyberVPS Space Station Team`), `AssemblyProduct`, `AssemblyVersion` (`2.3.0.0`), and `app.user.manifest` (`asInvoker` or explicit admin manifest).

## Honest Unsigned-Binary Status on Local Builds
Local builds compile without an Authenticode certificate when `signtool.exe` / `CYBERVPS_CODESIGN_PFX` / `CYBERVPS_CODESIGN_THUMBPRINT` are absent (`SignatureStatus: NotSigned`). Windows Defender SmartScreen naturally warns on unsigned downloaded executables until a valid Authenticode certificate signs the release artifacts via `installers/windows/sign-release.ps1`.
