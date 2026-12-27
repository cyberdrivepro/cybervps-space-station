# Standard Mode Fallback Guarantee (Phase 16)

CyberVPS guarantees that denying administrator elevation never prevents device enrollment or breaks an existing connection.

## Windows Security Scope Separation
- **Standard User Scope (`%LocalAppData%\CyberVPS` or `CyberVPS-User-Agent-x64.msi`)**:
  - Zero administrator privileges or UAC approval required.
  - Registers under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CyberVPSAgent` and Add/Remove Programs (`HKCU\...\Uninstall\CyberVPSAgent`).
  - Launches agent with `--mode standard` (`install_scope: "standard"`).
  - Supports user-level files, terminal, diagnostics, SSH client, and authorized current-session support without claiming SYSTEM or cross-session capabilities.
- **Dashboard Honesty**: `GET /api/v1/installer/status` reports `status_label: "Connected — Standard Mode"` whenever running in user scope so operators know exact capability boundaries.
