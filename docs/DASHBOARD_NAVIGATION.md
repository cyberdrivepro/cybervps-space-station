# CyberVPS 3.0 Navigation Structure

Implemented in `apps/dashboard/src/modules/dashboard-3-shell.js` (`CyberShell.GROUPS`) and `apps/dashboard/index.html`.

## Six Collapsible Navigation Groups
1. **A · WORKSPACE**: Overview (`overview`), Multi-PC Wall (`wall`), Instances Fleet (`machines`), Unified Device Workspace (`device-workspace`), Virtual Mesh (`vpn`), TCP Port Bridge (`bridge`), WireGuard & Infra (`infra`).
2. **B · REMOTE ACCESS**: Remote Desktop (`desktop`), Web Terminal (`terminal`), Session Manager (`sessions`), File Manager (`files`), Connectivity & SSH (`connectivity`), Public Tunnels (`tunnels`), All-Port Explorer (`ports`).
3. **C · OPERATIONS**: Applications (`apps`), Processes (`processes`), Services (`services`), Monitoring (`monitoring`), Hardware (`hardware`), Device Intel (`details`), Network (`network`), Firewall (`firewall`), Event Viewer (`eventviewer`), Registry (`registry`), Updates (`updates`), Backup & Restore (`backups`), Disaster Recovery (`recovery`), Automation (`automation`), Jobs Center (`jobs`).
4. **D · SECURITY & AUDIT**: Obsidian Security & Blackout (`security`), Admin Maintenance Mode (`maintenance`), Resilience & Integrity (`resilience`), Activity & Audit Logs (`logs`).
5. **E · DEPLOYMENT**: Installer Center (`installer`), Agent Management (`agents`), Multi-Backend HA (`backends`), Custom Hosting (`hosting`).
6. **F · ADMINISTRATION & AI**: AI Remote Copilot (`copilot`), System Doctor (`doctor`), Open-Source Hub (`integrations`), Replit VPS Lab (`replit`), Settings (`settings`).

Supports live sidebar text filtering, collapsible groups (`cvps_nav_groups`), starred pinned favorites (`★`, `cvps_nav_favs`), desktop rail collapse (`⇔`), and `Ctrl+K` Global Command Palette.
