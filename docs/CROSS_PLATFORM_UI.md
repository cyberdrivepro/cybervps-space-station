# Cross-Platform UI Capability Model (`capability-adapter.js`)

CyberVPS 3.0 supports Windows PCs/Servers alongside Linux VPS/Servers without faking Windows-specific capabilities on Linux.

## Normalization Logic
`window.CyberCapabilities.normalizeDevice(machine)` computes:
- `platform`: `'windows'` | `'linux'` | `'unknown'` (derived from `os_full_version`, `os`, or `platform`).
- `install_scope`: `'Administrator Managed'` vs `'Standard User'`.
- `stale`: `true` if `status !== 'online'` or `last_seen` age > 90s.
- `capabilities`: Explicit boolean flags combining agent-reported `machine.capabilities` with OS-level rules:
  - `registry`: `true` ONLY on Windows; strictly `false` on Linux.
  - `remote_desktop`: `true` on Windows or on Linux only when explicit `remote_desktop` / `vnc` / `gui` capability is reported by the agent.
  - `event_logs`: routes UI labels to `Windows Event Viewer` on Windows and `Linux Syslog / Journald` on Linux.
  - `terminal`, `ssh`, `file_manager`, `process_manager`, `service_manager`, `monitoring`, `network_manager`, `backup`, `automation`, `updates`, `resilience`: checked per platform and never exposed as active on `unknown` devices without capability confirmation.
