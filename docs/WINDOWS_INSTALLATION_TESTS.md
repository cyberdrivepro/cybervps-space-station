# CyberVPS Phase 11 — Windows Installation & Packaging Tests

**Host:** Microsoft Windows 10 Pro x64 (`10.0.19045 Build 19045`), `.NET Framework 4.x csc.exe`, native Windows `makecab.exe` & `msiexec.exe`.

---

## 1. Critical MSI & EXE Audit Findings Fixed

Prior to Phase 11 hardening, installers passed build exit code `0` despite critical runtime gaps:
1. **`CyberVPS-Setup-*.exe` (previously ~23 KB):** Did not embed `universal-agent.py` or `cybervps.py` — offline hosts received a minimal sleep stub if mirrors were unreachable. **Fixed:** Compiled `.NET` embedded resources (`/resource:agent\universal-agent.py,CyberVPS.universal-agent.py`, `/resource:bin\cybervps.py,CyberVPS.cybervps.py`), increasing size to **819,712 bytes (800.5 KB)** with full offline deployment + `--repair` + `icacls` config hardening.
2. **`CyberVPS-Host-Agent-x64.msi` (previously ~20 KB):** Missing `FeatureComponents` table, invalid column types (`Error 2728: Table definition error: Component`), `Media.Cabinet = NULL` (no embedded files), missing `Upgrade` table rows, and unscheduled `CyberVPSInstallAction`. **Fixed:** Aligned exact Microsoft `.idt` MSI schema, generated MSZIP `agent.cab` (`148,908` bytes) containing `universal-agent.py`, `cybervps.py`, `cybervps.cmd`, and `msi-bootstrap.ps1`, embedded in `_Streams`, populated `FeatureComponents` + `Upgrade` + `InstallExecuteSequence`/`AdminExecuteSequence`, increasing MSI to **176,128 bytes (172 KB)**.

---

## 2. Verification Results Matrix

| Installer Test | Outcome | Observed Result | Classification |
|---|---|---|---|
| Full Build (`build-windows-installers.ps1 -Version 2.3.0`) | **Exit 0** | Built 3 EXEs (`819,712` bytes each), 1 MSI (`176,128` bytes), `checksums.sha256`, `release-manifest.json` | **PASS — Verified** |
| Standalone Offline EXE Install (zero adjacent files) | **Exit 0** | `CyberVPS-Setup-User-x64.exe --user --silent --no-launch --install-dir <sandbox>` extracted `universal-agent.py` (`729,526` bytes) & `cybervps.py` (`64,368` bytes) with exact repo SHA-256 match | **PASS — Verified** |
| Config ACL Verification | **Exit 0** | `icacls config.json` verified `NT AUTHORITY\SYSTEM:(F)`, `BUILTIN\Administrators:(F)`, and current user `(F)` with inheritance disabled | **PASS — Verified** |
| EXE `--repair` Verification | **Exit 0** | Corrupted `universal-agent.py` restored to exact SHA-256 while preserving `machine_id` inside existing `config.json` | **PASS — Verified** |
| Real `msiexec /a` CAB Extraction | **Exit 0** | Previous `Error 2728` / exit `1603` resolved; `msiexec /a CyberVPS-Host-Agent-x64.msi /qn` exited `0` and extracted bit-identical `universal-agent.py` & `cybervps.py` from `#agent.cab` | **PASS — Verified** |
| Live Interactive UAC `msiexec /i` & Machine Service Upgrade | **PARTIAL** | MSI `InstallExecuteSequence`, `Upgrade` table, and `msi-bootstrap.ps1` validated structurally and in administrative extract; live elevated machine-wide `msiexec /i` service enrollment test skipped to avoid mutating active host `%ProgramFiles%` / Scheduled Tasks | **PARTIAL** |
| EXE `--uninstall` Code Path | **PARTIAL** | Verified source logic & syntax; live global `--uninstall` not executed to avoid altering host environment | **PARTIAL** |
| Digital Authenticode Signature | **NotSigned** | `Get-AuthenticodeSignature` reports `NotSigned` (local build uses unsigned binaries; release pipeline requires PFX/HSM signing) | **FAIL / NOT SIGNED (Expected Local)** |
| Windows 11, Server 2019/2022/2025, Home, ARM64 | **N/A** | Not present on local test workstation | **NOT TESTED** |
