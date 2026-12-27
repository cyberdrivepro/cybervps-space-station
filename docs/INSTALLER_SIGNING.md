# Windows Release Signing Pipeline (`sign-release.ps1`)

Implemented in `installers/windows/sign-release.ps1` and integrated into `installers/windows/build-windows-installers.ps1`.

## Signing Capabilities
- **Executables & MSI (`.exe`, `.msi`)**: Uses Windows SDK `signtool.exe` with `/fd SHA256`, RFC 3161 timestamping (`/td SHA256 /tr http://timestamp.digicert.com` or custom `-TimestampUrl`), supporting either:
  - `CYBERVPS_CODESIGN_PFX` + `CYBERVPS_CODESIGN_PASSWORD`
  - `CYBERVPS_CODESIGN_THUMBPRINT` (Windows Certificate Store / HSM / EV USB token)
- **PowerShell Scripts (`install.ps1`, `scripts/install-agent.ps1`)**: Uses `Set-AuthenticodeSignature -HashAlgorithm SHA256` with timestamp server.
- **Release Gate (`-RequireSigned`)**:
  - Local dev builds emit a warning and report `NotSigned` honestly.
  - Passing `-RequireSigned` to `sign-release.ps1` or `build-windows-installers.ps1` fails with non-zero exit code if `signtool.exe` is missing, signing credentials are absent, or any artifact fails `Get-AuthenticodeSignature` (`Status != Valid`).

## Usage (Production Release Host with Certificate + Windows SDK)
```powershell
$env:CYBERVPS_CODESIGN_PFX = "C:\secrets\cybervps-codesign.pfx"
$env:CYBERVPS_CODESIGN_PASSWORD = "<secret>"
powershell -NoProfile -ExecutionPolicy Bypass -File installers/windows/build-windows-installers.ps1 -Version 2.3.0 -RequireSigned
```
