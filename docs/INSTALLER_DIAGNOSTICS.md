# Windows Installer Diagnostics & Verification Audit (Phase 14)

Implemented in `installers/windows/sign-release.ps1` and `installers/windows/build-windows-installers.ps1`.

## Diagnostic Output Schema
Running `sign-release.ps1` or `build-windows-installers.ps1` outputs a structured Authenticode diagnostic table for every packaged binary and PowerShell installer (`CyberVPS-Setup-x64.exe`, `CyberVPS-Setup-Admin-x64.exe`, `CyberVPS-Setup-User-x64.exe`, `CyberVPS-Host-Agent-x64.msi`, `install.ps1`, `install-agent.ps1`):
- `file` — Artifact filename
- `size_bytes` — Exact byte count
- `sha256` — Lowercase SHA-256 digest (also persisted to `dist/windows/checksums.sha256` and `dist/windows/release-manifest.json`)
- `signature_status` — Live `Get-AuthenticodeSignature` status (`Valid`, `NotSigned`, `HashMismatch`, etc.)

## Local Windows Host Verification (`v2.3.0`)
Verified on Windows 10 x64 host build environment:
- Compiler: `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`
- Offline EXE extraction check: Extracted `universal-agent.py` matches repository SHA-256 `8F119DE6B5958F57D6DCD2554D06EF353F1FAC9694208F68B08A13C4A6F1A034` bit-for-bit.
- MSI Administrative Unpack (`msiexec /a`): Unpacked `#agent.cab` yielding `universal-agent.py` (747,531 bytes) and `cybervps.py` (64,368 bytes) with exact repository SHA-256 match.
- Authenticode status on local host (no `signtool.exe` / PFX configured): `NotSigned` honestly reported, and `sign-release.ps1 -RequireSigned` exits non-zero as designed.
