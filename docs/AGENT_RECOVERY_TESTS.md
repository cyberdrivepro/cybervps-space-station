# Agent Recovery, Tamper Integrity & Installer Test Results (Phases 13 & 14)

All tests below ran after the final Phase 12–14 code and packaging edits on Windows 10 x64.

## Test Commands & Observed Results
| Suite | Command | Result | Key Observations |
| :--- | :--- | :--- | :--- |
| Windows Installer Packaging | `powershell -NoProfile -ExecutionPolicy Bypass -File installers/windows/build-windows-installers.ps1 -Version 2.3.0` | **PASS** | Built `CyberVPS-Setup-x64.exe`, `CyberVPS-Setup-Admin-x64.exe`, `CyberVPS-Setup-User-x64.exe` (838,656 bytes each with PE publisher metadata) and `CyberVPS-Host-Agent-x64.msi` (180,224 bytes); emitted `dist/windows/checksums.sha256` & `release-manifest.json`; honestly reported `NotSigned` (no local PFX/`signtool.exe`) |
| Signed Release Gate | `powershell -NoProfile -ExecutionPolicy Bypass -File installers/windows/sign-release.ps1 -RequireSigned` (via `test-phase12-14-connectivity-resilience.js`) | **PASS** | Properly exits non-zero when signing certificate / `signtool.exe` is missing |
| Installer Extraction, ACLs & MSI CAB | `verify_installers.ps1` | **PASS** | Standalone EXE extract matched repo `universal-agent.py` SHA-256 (`8F119DE6...`); `icacls` restrictive ACLs applied to `config.json`; `--repair` restored agent binary preserving `machine_id`; `msiexec /a` unpacked `#agent.cab` (`universal-agent.py` 747,531 bytes & `cybervps.py` 64,368 bytes exact SHA-256 match) |
| Agent Security & Token Lifecycle | `python tests/test-agent-security.py` | **PASS** (8/8) | PID liveness, duplicate prevention, Medium Integrity (`0x2000`, `DangerousPrivs=0`), Session 0 isolation, 228 apps discovered, PID guard, 64px tile-band diffing, single-use `--force-auth` |
| Windows Background Terminal | `python tests/test-windows-terminal.py` | **PASS** (5/5) | ConPTY streaming, persistent state, loops, `[Y/N]` prompt, clean teardown |
| Real Windows Execution | `python tests/test-real-windows-execution.py` | **PASS** (6/6) | Real PE headers (`cmd.exe`, `explorer.exe`), live subprocess stdout, process tree kill, verbose MSI log, 64-bit Win32 ctypes signatures |
| Phase 13 Tamper & Mode Probe | `node tests/test-phase12-14-connectivity-resilience.js` | **PASS** | `OperatingModeProbe` (`Normal Boot`), canonical SHA-256 `TamperIntegrityProbe`, 403 forged uninstall token rejection, HMAC single-use token issuance & `confirm: true` enforcement |

## Explicit Honest Gaps / NOT TESTED Items
- Authenticode signature validation (`SignatureStatus == Valid`) and Microsoft SmartScreen/Defender cloud reputation clearing on signed binaries remain **NOT TESTED** until signed in a release pipeline with a valid OV/EV code-signing certificate and `signtool.exe`.
- Safe Mode / Safe Mode with Networking / WinRE reboot transitions were verified via registry query handlers and schema tests; physical reboot into Safe Mode / WinPE was **NOT TESTED** in automated CI.
