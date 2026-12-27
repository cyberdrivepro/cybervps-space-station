# Out-of-Band Management Support & Boundaries (Phase 12)

Implemented in `agent/universal-agent.py` (`handle_protocol_matrix_probe`, `handle_hardware_deep_probe`) and exposed via `/api/v1/connectivity/:id/protocols` and `/api/v1/hardware/:id/deep`.

## Honest Hardware Detection Policy
Out-of-band (OOB) management such as Intel AMT / vPro or IPMI/BMC is **not** a universal software feature; it depends on chipset/firmware provisioning.
- **Windows (`intel_amt_vpro`)**: Checks for the Intel Local Management Service (`LMS`) via `psutil.win_service_get("LMS")`. When absent, CyberVPS explicitly reports `{ "available": false, "note": "LMS/MEI not detected on host" }` (or `supported: false` in `hardware_deep.out_of_band`).
- **IPMI / BMC (`ipmi_bmc`)**: Checks `/dev/ipmi0` on Linux; reports `available: false` on standard Windows desktops/laptops where IPMI devices are absent.
- **BIOS / UEFI & SMART Inventory**: `HardwareDeepProbe` queries `Win32_BIOS`, `Win32_BaseBoard`, `Win32_PhysicalMemory`, and `Get-PhysicalDisk` directly via PowerShell CIM, exposing real hardware telemetry alongside honest OOB status.
