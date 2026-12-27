# Dashboard 3.0 Performance & Resource Budget

- **Lazy On-Demand Data Loading**: Device Workspace tabs (`hardware`, `security`) and Installer/Jobs Centers fetch APIs only when mounted/selected — selecting 1,000 devices in the fleet inventory never triggers per-device hardware/event RPC storms.
- **Zero Heavy Framework Overhead**: Pure compiled vanilla JS modular bundle (`scripts/build-dashboard.js`): total compiled HTML size `1,344,536` bytes (`apps/dashboard/index.html === index.html`) with gzip transport compression enabled in `services/server.js`.
- **Pagination & Client Filtering**: Server-side pagination via `/api/v1/fleet/devices?page=...&limit=...&os=...` paired with instant DOM row filtering (`applyFleetFilter`) for hostname/ID/OS/status queries.
- **Clean Timer & Subscription Lifecycle**: Shell freshness pill updates cheaply from existing `window.appState.machines` rather than issuing redundant polling loops.
