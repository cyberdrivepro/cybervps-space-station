# Windows Installer Test Results (Phases 15–19)

Executed on Windows 10 x64 against the v2.3.0 packaged release artifacts built by `installers/windows/build-windows-installers.ps1`.

## Verified Suites & Commands
| Test / Check | Command | Result | Summary |
| :--- | :--- | :--- | :--- |
| Full Master Regression Suite | `node tests/run-all-tests.js` | **PASS** (`[TEST 1]`–`[TEST 72]`) | Exited `0` with all legacy, Phase 1–14, 5-in-1, and Phases 15–19 installer tests passing |
| Phases 15–19 Dedicated E2E | `node tests/test-phase15-19-oneclick-installer.js` | **PASS** | Auth/RBAC (`401`/`403`), `CVPS-XXXX-XXXX` 1-time code mint/redeem/replay-block, dashboard preconfigured installer (no permanent secrets), live agent handover (`Standard Mode` -> `Administrator Managed Mode`), protected `--install-worker`, `CyberVPS-Setup-x64.exe --diagnostics`, `msiexec /a` unpack of `CyberVPS-User-Agent-x64.msi` into `LocalApp\CyberVPS` |
| Lifecycle & Manifest Validation | `node tests/test-lifecycle-and-windows-installer.js` | **PASS** | Verified 6 built artifacts, exact `checksums.sha256` SHA-256 verification, `release-manifest.json`, and `--help` output |
| UAC Fallback & Obsidian Security | `node tests/test-uac-fallback-and-blackout-security.js` | **PASS** | Verified `Win32Exception` `1223` (`ERROR_CANCELLED`) fallback, `ALLUSERS=2`/`MSIINSTALLPERUSER=1`, and security APIs |
| Installer Payload & Repair Audit | `verify_installers.ps1` | **PASS** | Verified offline extraction SHA-256 match against repo `universal-agent.py`, restrictive `icacls` ACLs, `--repair` preserving `machine_id`, and `msiexec /a` CAB extraction |

## Explicit Honest Gaps / NOT TESTED Items
- Authenticode signing (`signtool.exe` / OV or EV certificate) and clean-VM GUI mouse click interaction on Windows 11 x64 / Windows Server 2019–2025 / Windows ARM64 were **NOT TESTED** in this host run (artifacts remain `NotSigned` in local dev builds).
