# Dashboard 3.0 Security & Access Control

Frontend visibility controls (`capability-adapter.js`, button disabling, confirmation dialogs) are strictly UX helpers and **never** replace server-side authorization in `services/server.js`.

## Key Safeguards
1. **Deny-by-Default Backend Enforcement**: All operational, SSH, resilience, installer-generator, jobs, and fleet endpoints return `401 Unauthorized` without valid credentials and `403 Forbidden` when invoked by `viewer` tokens (`isViewerDeniedRequest`).
2. **Zero Credential Exposure in Browser State**:
   - SSH private keys are encrypted at rest (`encryptSecretAtRest`) and stripped before serialization (`sanitizeProfileOut`).
   - Preconfigured dashboard installers generated via `POST /api/v1/installer/generate` contain only short-lived `cvps_boot_*` capability tickets — never reusable `PAIRING_KEY` or `ADMIN_SECRET`.
3. **Destructive Action & AI Safety**:
   - Uninstall token issuance (`mintUninstallToken`) requires explicit confirmation and produces audit trail entries.
   - AI Copilot (`/api/v1/copilot/diagnose`) is strictly `read_only_diagnostic` with `approval_required_for_changes: true`.
   - `Ctrl+K` Command Palette only jumps to views or filters; it never auto-executes privileged commands.
