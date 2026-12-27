# CyberVPS 3.0 Design System

Implemented in `apps/dashboard/index.html` CSS variables and `apps/dashboard/src/modules/dashboard-3-shell.js`.

## Visual Identity & Themes
- **Dark Command Primary (`data-theme="dark"`)**: Graphite/midnight navy backgrounds (`--bg-base: #080b11`, `--bg-subtle: #0d121c`, `--bg-surface: #121826`), cyan/blue active accents (`--accent-cyan: #00f0ff`), violet (`--accent-violet: #8b5cf6`), emerald healthy (`#10b981`), amber warnings (`#f59e0b`), and red critical alerts (`#ef4444`).
- **Light Mode (`data-theme="light"`)**: Crisp neutral slate surface (`#ffffff` / `#f8fafc`) toggled via the header theme button.
- **Density Engine**: User-selectable `Balanced` (default), `Compact` (`body.density-compact` tighter card/table padding), and `Spacious` (`body.density-spacious`), persisted in `localStorage` (`cvps_density`).
- **Typography & Controls**: `Inter` UI typography paired with `Geist Mono` monospace IDs, IPs, ports, and SHA-256 digests; consistent `card`, `kpi-card`, `badge-*`, `btn-primary` / `btn-secondary`, and modal overlay styling.
