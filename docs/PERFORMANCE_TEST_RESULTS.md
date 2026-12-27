# CyberVPS Phase 11 — Performance & Reliability Test Results

**Host:** Microsoft Windows 10 Pro x64 (`10.0.19045 Build 19045`), Node.js `v26.8.1`, Python `3.14.7`

---

## 1. Live Reliability & Recovery Results

| Scenario | Classification | Measured Behavior |
|---|---|---|
| Control Plane Forced Restart (`TerminateProcess` -> Respawn) | **PASS — Verified** | Immediate `flushPersistentState()` preserves `automationJobs`, `deviceGroups`, `hostBackups`, `registrySnapshots`, and `alertRules`. Live Python Windows Agent reconnected cleanly over WebSocket within **1,654 ms** (also observed **889–1,246 ms** on prior runs). |
| Interrupted Pending Job Recovery | **PASS — Verified** | Synthetically persisted `'running'` job in `server-state.json` transitioned to `'interrupted_recovered'` automatically upon Control Plane boot (`recoverInterruptedRuns()`). |
| Agent Restart & Replay State Survival | **PASS — Verified** | DPAPI `command_secret` reloads from disk and `seen_nonces.json` survives full agent process restart; duplicate nonces are rejected after restart. |
| Offline Command Timeout Handling | **PASS — Verified** | Host RPC requests enforce configured `timeoutMs` cleanly without hanging the Control Plane event loop. |
| Real Database Restart (Multi-Node Active-Active HA) | **NOT TESTED** | Local single-node durability uses SQLite WAL / atomic JSON snapshots; live PostgreSQL HA failover **NOT TESTED** here. |

---

## 2. Fleet Scale Simulation Benchmarks (1 -> 1,000 Devices)

Measured in `tests/test-phase11-e2e-security-perf.js` exercising `WindowsPlatformCore` HMAC command signing, paginated device filtering (`queryFleetDevices`, page 1, limit 50, text + tag filter), bounded concurrent bulk dispatch (`concurrency: 25`, capped at 200 targets), and Node.js RSS memory:

| Simulated Devices | Seed + Per-Device HMAC Sign (ms) | Paginated Query (ms) | Bulk Dispatch (ms / targets) | Process RSS (MB) | Classification |
|---|---|---|---|---|---|
| `1` | `1.89` | `1.02` | `0.33` (1 target) | `50` | **PASS (Simulated)** |
| `10` | `1.53` | `0.08` | `0.09` (10 targets) | `50` | **PASS (Simulated)** |
| `50` | `4.21` | `0.15` | `0.22` (50 targets) | `50` | **PASS (Simulated)** |
| `100` | `6.35` | `0.17` | `0.20` (100 targets) | `50` | **PASS (Simulated)** |
| `1,000` | `51.97` | `0.92` | `0.27` (200 targets) | `52` | **PARTIAL — Simulated Only** |

> **Important Honesty Note:** The 1,000-device benchmark measures Control Plane in-memory indexing, HMAC signing, pagination, and async worker scheduling with simulated machines. Sustaining 1,000+ simultaneous **physical TCP/WebSocket connections** and 2-second live telemetry ingestion across real WAN links is **NOT TESTED** and depends on OS socket limits, TLS termination, and PostgreSQL persistence.
