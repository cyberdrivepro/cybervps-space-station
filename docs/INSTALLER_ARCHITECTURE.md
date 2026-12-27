# CyberVPS Windows Installer Architecture (Phases 15–19)

The Windows packaging and deployment architecture spans six built artifacts (`build-windows-installers.ps1`) backed by a transactional coordinator (`CyberVPS-Setup.cs`) and backend lifecycle APIs (`services/core/installer-engine.js`, `migrations/006_installer_lifecycle.sql`).

## Installer Artifacts (`dist/windows/`)
1. **`CyberVPS-Setup-OneClick-x64.exe`** (`/target:winexe /define:GUI_DEFAULT`): Console-free graphical One-Click setup (`CyberVPSOneClickForm`). Primary button `YES — INSTALL & CONNECT` executes synchronous click acknowledgement immediately, starts the detached standard-user coordinator (`--install-worker`), and avoids any initial UAC prompt.
2. **`CyberVPS-Setup-x64.exe`** (`/target:exe`, `asInvoker` manifest): Universal dual-mode bootstrapper supporting `--gui`, `--silent`, `--user`, `--admin`, `--scope auto|user|machine`, `--code`, `--repair`, `--uninstall`, `--diagnostics`, and `--install-worker`.
3. **`CyberVPS-Setup-Admin-x64.exe`** (`requireAdministrator` manifest): Explicit elevated setup registering the 24/7 Windows Task (`CyberVPSAgent` under `NT AUTHORITY\SYSTEM`) in `%ProgramData%\CyberVPS`.
4. **`CyberVPS-Setup-User-x64.exe`** (`asInvoker` manifest): Standard-user setup targeting `%LocalAppData%\CyberVPS` without requiring UAC.
5. **`CyberVPS-Host-Agent-x64.msi`**: Enterprise Windows Installer package (`ALLUSERS=2`, `MSIINSTALLPERUSER=1`, embedded `#agent.cab`) for GPO/Intune/SCCM.
6. **`CyberVPS-User-Agent-x64.msi`**: Dedicated Per-User Windows Installer package (`LocalAppDataFolder`, separate `ProductCode` and `UpgradeCode`, `MSIINSTALLPERUSER=1`) for non-privileged deployment.
7. **`install.ps1` / `scripts/install-agent.ps1`**: Parameterized PowerShell installer (`-Scope`, `-EnrollmentMode`, `-EnrollmentCode`, `-Repair`, `-Uninstall`, `-Diagnostics`).
