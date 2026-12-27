# Transparent Agent Tamper Protection (Phase 13)

Implemented in `services/core/resilience-engine.js` and `agent/universal-agent.py` (`handle_tamper_integrity_probe`, `_reconcile_shadow_mirror`).

## Security & Transparency Principles
Unlike malware-like persistence techniques, CyberVPS uses strictly transparent, enterprise-standard integrity verification:
- **Single Canonical Directory**: The agent executes from one canonical installation directory (`C:\ProgramData\CyberVPS` for SYSTEM/admin installs, `%USERPROFILE%\.cybervps` for standard user installs). Covert multi-directory cloning and hidden secondary copies were removed in Phase 13/14.
- **No Anti-Security Evasion**: Never modifies Windows Defender, never adds Defender exclusions, and never drops hidden VBS/registry persistence scripts (`install.ps1` and `CyberVPS-Setup.cs`).
- **SHA-256 & ACL Verification (`POST /api/v1/resilience/:id/verify-integrity`)**:
  - Computes live SHA-256 of the running canonical `universal-agent.py`.
  - On Windows, inspects `icacls` on `config.json` and flags overly permissive grants (`Everyone:(F)`, `BUILTIN\Users:(F)`) as anomalies.
  - Verifies DPAPI protection flag (`dpapi_protected`) on Windows configs.
  - Persists structured verification events in `tamper_and_uninstall_events` and the control-plane audit log.
