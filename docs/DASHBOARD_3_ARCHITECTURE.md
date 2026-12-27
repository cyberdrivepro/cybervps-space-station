# CyberVPS 3.0 Advanced Operations Dashboard Architecture

Built iteratively on top of the existing vanilla JavaScript modular compiler (`scripts/build-dashboard.js` → compiled byte-identical `apps/dashboard/index.html` and root `index.html`) with zero modifications required to break existing backend contracts (`services/server.js`, `services/core/*`).

## Frontend Module Layout (`apps/dashboard/src/`)
- **`core/state.js` / `core/api-client.js` / `core/router.js` / `core/theme.js`**: Core hash routing, fetch wrapper with auth headers, state store, and dark/light theme variables.
- **`modules/capability-adapter.js`**: Normalizes enrolled Windows, Linux, and Unknown devices into a unified capability schema without assuming Windows-only features exist on Linux.
- **`modules/dashboard-3-shell.js`**: Implements the 6-group collapsible navigation shell, pinned favorites (`localStorage`), sidebar filter, rail collapse (`68px`), header `Ctrl+K` Global Command Palette (`#cvps-cmd-palette`), balanced/compact/spacious density modes, and live freshness counter.
- **`modules/device-workspace-view.js`**: Implements the unified **Device Operations Workspace** (`#view-device-workspace`) with capability-gated tabs (`Summary`, `Live Desktop`, `Terminal & SSH`, `Files`, `Processes & Services`, `Hardware & Network`, `Security & Logs`, `Registry (Win)`, `Backups & Automation`).
- **`modules/dashboard-3-ops.js`**: Dedicated **`Installer Center`** (`#view-installer`), **`Jobs Center`** (`#view-jobs`), Overview 3.0 fleet breakdown cards (`#c3-overview-strip`), and Fleet table filter/CSV export toolbar (`#c3-fleet-filter-bar`).
- **Preserved Specialized Views**: `fleet-view.js`, `terminal-view.js`, `file-manager-view.js`, `maintenance-view.js`, `windows-platform-views.js`, `connectivity-resilience-views.js`, `cyber-control-view.js`, etc. remain intact and linked cleanly across the 6 navigation groups.
