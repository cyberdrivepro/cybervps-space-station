# Universal Connectivity & Protocol Matrix (Phase 12)

CyberVPS Space Station exposes a unified protocol discovery and orchestration layer implemented in `services/core/connectivity-engine.js` and `agent/universal-agent.py` (`handle_protocol_matrix_probe`).

## Supported Protocol Capabilities
- **WebSocket / Encrypted Control Relay (`websocket_relay`, `https_api`, `tcp_relay`)**: Always-available reverse outbound WebSocket transport over TLS (production) or HTTP/WS (local development).
- **SSH (`ssh_client`, `ssh_server`, `sftp`, `scp`, `ssh_keyscan`)**: Inspects host OpenSSH client/server tools (`shutil.which("ssh")`, `sftp`, `scp`, Windows `sshd` service via `psutil.win_service_get`).
- **RDP (`rdp`)**: Queries `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\EditionID` on Windows; detects Windows Pro/Enterprise/Server vs Home/Core/Starter honestly without bypassing edition restrictions.
- **WinRM & PowerShell Remoting (`winrm`, `powershell_remoting`)**: Inspects the Windows `WinRM` service state and WinRM HTTPS listener configuration (`Get-WSManInstance -ResourceURI winrm/config/listener -Enumerate`).
- **Private Mesh SMB (`smb_private`)**: Reported available only on Windows hosts; never exposed directly to public endpoints by default.
- **Out-of-Band (`intel_amt_vpro`, `ipmi_bmc`)**: Probes `LMS` Windows service or `/dev/ipmi0` Linux device; reports `available: false` when hardware support is absent.

## REST Endpoints
- `GET /api/v1/connectivity/:id/protocols` -> Invokes live `ProtocolMatrixProbe` on target node.
- `GET /api/v1/openssh/:id/status` -> Invokes live `WindowsRemoteMgmtProbe` (`scope: "openssh"`).
- `GET /api/v1/winrm/:id/status` -> Invokes live `WindowsRemoteMgmtProbe` (`scope: "winrm"`).
- `POST /api/v1/winrm/:id/exec` -> Invokes authorized `WinRmExec` over PowerShell (`Invoke-Command -UseSSL` for remote hosts; local commands validated against target character injection).
