# Protected Installation & Recovery Test Results (Phase 19)

| Scenario | Verification Coverage | Result | Notes |
| :--- | :--- | :--- | :--- |
| Protected Worker Execution (`--install-worker`) | Executed real `CyberVPS-Setup-x64.exe --install-worker <txPath> --install-dir <tmp> --no-launch` inside `test-phase15-19-oneclick-installer.js` | **PASS** | Clean BOM-free UTF-8 `install-tx.json` state transition -> `COMPLETE`, deployed canonical `universal-agent.py` |
| Upgrade & Repair Identity Preservation | Executed `CyberVPS-Setup-x64.exe --repair` in `verify_installers.ps1` + `ResolveOrPreserveMachineId` | **PASS** | Preserved existing `machine_id=cvps_install_verify` while restoring agent binary |
| UAC Cancellation Fallback (`1223`) | Audited & verified in `test-uac-fallback-and-blackout-security.js` + `CyberVPS-Setup.cs` | **PASS** | `Win32Exception` `1223` cleanly falls back to standard user mode without deleting working install |
| Duplicate Single-Use Code / Concurrency Guard | Tested in `test-phase15-19-oneclick-installer.js` (`403` code replay block) + `Global\CyberVPSInstallCoordinatorLock` mutex in `CyberVPS-Setup.cs` | **PASS** | Replayed code blocked (`403`) |
| Offline Control Plane Graceful State | Executed real `--install-worker` pointing at unreachable `http://127.0.0.1:19999` | **PASS** | Reported `"Pending Enrollment (Control Plane unreachable; local agent queued retry)"` instead of false success |
| Interactive Alt+F4 / FormClosing & Power-Loss Mid-Write | Code implemented (`OnFormClosingHandler` Yes/No/Cancel + `.bak` rollback + `cancel.flag`), physical GUI window click/power-off **NOT TESTED** interactively | **PARTIAL / NOT TESTED** | Verified structurally by assertion and worker execution; manual interactive GUI click-testing recommended on target Windows desktop |
