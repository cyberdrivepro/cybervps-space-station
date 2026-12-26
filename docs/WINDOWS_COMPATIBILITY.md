# CyberVPS — Windows Compatibility Matrix & Edition Constraints

## 1. Supported Operating Systems & Architectures

| OS / Platform | Architecture | Agent (`universal-agent.py`) | Installers (`install.ps1`, `.exe`, `.msi`) | Remote Desktop / RDP Notes |
|---|---|---|---|---|
| **Windows 10** (Pro, Enterprise, Education) | `x64`, `ARM64`* | Supported | `x64` native tested; `ARM64` runs `install.ps1` / x64 emulation if .NET/Python present | Full RDP host (`TermService`), ConPTY (`>= 1809`), GDI+ capture, Defender, Event Logs |
| **Windows 10 Home** | `x64` | Supported | Supported (`User` / `Admin` modes) | **OS Limitation**: No incoming Microsoft RDP server (`Termsrv`). Use Native Live HD (GDI+), VNC, or RustDesk; platform detects & explains Home restriction |
| **Windows 11** (Pro, Enterprise) | `x64`, `ARM64`* | Supported | Supported | Full RDP host, ConPTY, GDI+, `winget`, Defender, Event Viewer |
| **Windows 11 Home** | `x64` | Supported | Supported | **OS Limitation**: No incoming Microsoft RDP host; use Native Live HD / VNC / RustDesk |
| **Windows Server 2016** | `x64` | Supported (ConPTY requires Win10 1809+ / Server 2019+) | Supported | **Legacy Note**: Server 2016 lacks ConPTY API (`CreatePseudoConsole`); falls back to pipe-based shell on Server 2016; RDP multi-session supported |
| **Windows Server 2019 / 2022 / 2025** | `x64` | Supported (subject to OS build verification) | Supported | Full ConPTY, multi-user RDP session enumeration (`qwinsta` / `WTS`), Windows Update & Services |

*\*ARM64 note: Native MSI (`CyberVPS-Host-Agent-x64.msi`) targets x64; on Windows 11 ARM64, `install.ps1` runs with ARM64/x64 Python 3.x and WoW64/.NET compatibility.*

---

## 2. Privilege & Session-0 Matrix

| Capability | Standard User Agent | Administrator / SYSTEM Service Agent |
|---|---|---|
| Host telemetry, processes list, files (user-accessible), ConPTY (`standard`) | Full Support | Full Support |
| ConPTY (`admin` profile) | **Fail-closed rejected (Exit 1)** | Allowed only when explicitly authorized |
| Interactive Screen Capture (GDI+) & Desktop Launch | Works directly in active user session | Session 0 service cannot capture console directly without active user session; uses interactive session token bridge or RustDesk/VNC |
| Service Start/Stop/Config, Firewall Rule Edits, `HKLM` Registry Writes, `Security` Event Log, Enable RDP | **Requires Administrator (`WinError 5` / `740`)** — returns clear elevation error | Supported |
| Temporary Maintenance Read-Only (`S_IREAD`) | Supported on user-owned files/dirs | Supported across authorized paths |

---

## 3. Additional Optional External Dependencies
- **Windows Package Manager (`winget`)**: Required for approved app install/uninstall in Application Manager; missing on older Server LTSC builds without Desktop App Installer (reported gracefully).
- **Portable/System Python 3.10–3.14**: Auto-staged with SHA-256 verification by `install.ps1` if absent.
- **.NET Framework 4.0+ (`csc.exe`)**: Required only when compiling `CyberVPS-Setup*.exe` from source on build machines.
- **RustDesk / TightVNC / TigerVNC / Cloudflared**: Optional protocol sidecars (`cloudflared` binary pinned with SHA-256 verification).
