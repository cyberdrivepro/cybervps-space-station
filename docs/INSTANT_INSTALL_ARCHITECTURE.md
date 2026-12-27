# Instant Connect + Background Install Architecture (Phase 16 & 17)

CyberVPS follows a **Zero-Blocking Two-Stage Flow**:

```
User clicks "YES — INSTALL & CONNECT"
  ├── UI Thread (Synchronous):
  │     • Disable button (duplicate-click guard)
  │     • Update status -> "Starting CyberVPS..."
  │     • Spawn detached `--install-worker <txFile>` via `BeginInvoke`
  │
  └── Stage 1: Fast-Path Coordinator (No UAC, Standard User):
        1. Extract bundled `universal-agent.py` + `cybervps.py`
        2. Preserve existing `machine_id` (if upgrading/repairing)
        3. Redeem 1-time `CVPS-XXXX-XXXX` code if supplied (`/api/v1/installer/codes/redeem`)
        4. Apply restrictive `icacls` permissions + register Add/Remove Programs
        5. Start headless background `pythonw.exe` agent (`--mode standard`)
        6. Probe `/health` & report state (`/api/v1/installer/state`) honestly:
           - Reachable -> `CONNECTED_STANDARD` ("Connected — Standard Mode")
           - Unreachable -> `OFFLINE_PENDING` ("Pending Enrollment (Offline)")
```

Stage 2 (**`Enable Admin Features`**) is strictly user-initiated via a separate button (`OnElevateClick`), invoking legitimate Windows UAC (`runas` + `--upgrade-from-user`). Declining UAC (`1223` / `ERROR_CANCELLED`) never removes or interrupts the active Standard Mode agent.
