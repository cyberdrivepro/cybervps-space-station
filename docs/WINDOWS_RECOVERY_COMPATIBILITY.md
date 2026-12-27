# Windows Recovery & Safe Mode Compatibility (Phase 13)

Implemented in `agent/universal-agent.py` (`handle_operating_mode_probe`) and `services/core/resilience-engine.js` (`GET /api/v1/resilience/:id/status`).

## Operating Mode Detection
`OperatingModeProbe` inspects the Windows Registry without spoofing or bypassing OS boot protections:
- **Safe Mode Detection**: Queries `HKLM\SYSTEM\CurrentControlSet\Control\SafeBoot\Option` (`OptionValue` + `UseAlternateShell`):
  - `OptionValue == 1` -> `"Safe Mode"` (or `"Safe Mode with Command Prompt"` if `UseAlternateShell` is set)
  - `OptionValue == 2` -> `"Safe Mode with Networking"`
  - Absent -> `"Normal Boot"`
- **WinPE / Windows Recovery Environment**: Checks `HKLM\SYSTEM\CurrentControlSet\Control\MiniNT`. When present, reports `is_winpe: true` and `agent_capabilities_available: false` to clearly indicate live WinRE recovery boundaries.
- **Pending Update Reboot**: Inspects `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending` and reports `windows_update_reboot_pending`.

## Operational Boundaries
In Safe Mode without Networking or in offline WinPE, remote control-plane connectivity is naturally unavailable unless WinRE networking drivers and explicit recovery tooling are loaded by an administrator.
