# Unified Device Operations Workspace (`device-workspace-view.js`)

Triggered by clicking **`Workspace`** on any row in `#view-machines`, selecting a device in `Ctrl+K`, or navigating to `#device-workspace`.

## Workspace Anatomy
- **Header Telemetry Bar**: Displays device hostname, normalized platform/distribution/architecture badge, installation mode (`Administrator Managed` vs `Standard User`), live freshness indicator (`FRESH · <age>` or `STALE · <age>` when offline / >90s), Virtual IP, CPU/RAM metrics, and quick machine switcher `<select>`.
- **Capability-Gated Tabs**:
  - `Summary` — Displays all 17 normalized capability booleans (`SUPPORTED` / `UNSUPPORTED`) and quick jump actions.
  - `Live Desktop` — Opens remote desktop & RDP/user session management when `capabilities.remote_desktop` is true.
  - `Terminal & SSH` — Routes to PowerShell/CMD on Windows or Linux Shell + Saved SSH Profiles on Linux (`capabilities.terminal`).
  - `Files` — Dual-pane SFTP / NTFS / Linux file explorer (`capabilities.file_manager`).
  - `Processes & Services` — Live process tree and OS service control (`capabilities.process_manager`).
  - `Hardware & Network` — Executes `/api/v1/hardware/:id/deep` and `/api/v1/connectivity/:id/routes`.
  - `Security & Logs` — Shows platform-appropriate logs (`Windows Event Viewer` vs `Linux Syslog / Journald`) and `/api/v1/resilience/:id/status`.
  - `Registry (Win)` — Automatically disabled (`N/A`) with explicit message on Linux hosts.
  - `Backups & Automation` — Scoped backups and scheduled tasks.
