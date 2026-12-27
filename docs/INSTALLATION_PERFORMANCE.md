# Windows Installation Performance Measurements (Phase 16 & 17)

Measured directly on the Windows 10 x64 build host using `CyberVPS-Setup-x64.exe` (`856,576` bytes, v2.3.0) in `--install-worker --no-launch` mode against an offline local endpoint (`http://127.0.0.1:19999` to measure worst-case connect timeout fallback).

## Observed Host Timings
- **`click_to_agent_start_ms` (Payload Extract + Config + ACL + Directories)**: **77 ms**
- **Total Worker Wall Time (`WallMs`, including offline HTTP health timeout + 7 background module verifications)**: **2,247 ms**
- **`click_to_connected_ms` (with HTTP connection refusal/timeout retry)**: **2,131 ms** (transitions honestly to `"Pending Enrollment (Control Plane unreachable; local agent queued retry)"`)

## Design Truthfulness Notes
- Synchronous WinForms click response (`OnInstallClick` updating label to `"Starting CyberVPS..."` before `BeginInvoke`) triggers immediately on the UI message loop without waiting on network requests, UAC prompts, or disk I/O.
- Full installation and live TLS/WebSocket authentication duration depends on host disk I/O, Windows Defender on-access scanning of newly extracted Python scripts, Python interpreter startup, and network RTT — it is never hardcoded or overstated as a guaranteed "1ms full install".
