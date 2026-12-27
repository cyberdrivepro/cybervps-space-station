# CyberVPS Phase 11 — Known Limitations & Scope Boundaries

1. **Simulated vs. Physical 1,000-Device Fleet:**
   - Fleet indexing, HMAC signing, pagination, and bounded bulk concurrency were benchmarked up to `1,000` simulated devices (`0.92ms` query, `52 MB` RSS), while live WebSocket E2E was tested with a single live physical Windows agent.
   - True 1,000+ concurrent live WebSocket connections and PostgreSQL multi-node active-active failover remain **NOT TESTED**.

2. **OS & Architecture Coverage Matrix:**
   - **Verified on:** Windows 10 Pro x64 (`10.0.19045`) and Linux CI environment (`ubuntu-latest`, covered upon GitHub Actions push).
   - **NOT TESTED locally:** Windows 11 x64, Windows Server 2019 / 2022 / 2025, Windows Home edition live host (RDP limitation verified via edition detection rules), ARM64 Windows hardware, and multi-user live RDP Session 0 -> Session N elevation bridges.

3. **Installer Signing & Live System-Wide Install:**
   - Local EXE and MSI installers (`release-manifest.json`, `checksums.sha256`) are unsigned (`authenticode_status: NotSigned`) until a real code-signing certificate is configured in release CI.
   - Standalone offline EXE extract + `--repair` + `icacls` ACL + `msiexec /a` CAB extraction are verified (`exit code 0`), whereas full machine-wide `%ProgramFiles%` elevated `msiexec /i` and Windows Startup Task registration were validated structurally rather than executed globally on this workstation.

4. **Windows Update Active Package Install (`Microsoft.Update.Session`):**
   - `WindowsUpdateStatus` and filtered `WindowsUpdateInstall` COM invocation are implemented cleanly; active Windows Update downloading/rebooting (`shutdown /r`) was intentionally not forced against this host OS.

5. **Native TLS / mTLS Enforcement:**
   - Native HTTPS/mTLS server listener (`CYBERVPS_TLS_CERT`, `CYBERVPS_TLS_KEY`, `CYBERVPS_MTLS_CA`, `CYBERVPS_MTLS_REQUIRE=true`) is opt-in via environment variables. Local loopback dev runs default to HTTP until certificates are supplied.

6. **Cross-Restart Server Replay State:**
   - Agent replay protection (`seen_nonces.json`) survives agent restarts. Control Plane outgoing nonce generation uses cryptographically random 12-byte nonces (`crypto.randomBytes(12)`) + timestamp window.

7. **No C++ Control Plane (`server.cpp`):**
   - No `server.cpp` exists in the repository; the production Control Plane is Node.js (`services/server.js` + modular `services/core/*`).
