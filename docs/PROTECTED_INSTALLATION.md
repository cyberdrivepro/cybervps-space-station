# Protected Installation & Background Job Lifecycle (Phase 19)

Implemented in `installers/windows/CyberVPS-Setup.cs` (`RunProtectedInstallWorker` & `CyberVPSOneClickForm.OnFormClosingHandler`).

## Core Safeguards (Zero OS Hooking / Zero Trap Policy)
CyberVPS **never** installs keyboard hooks to block `Alt+F4`, never disables Windows Task Manager, and never hides from OS termination controls. Instead:
1. **Mutex & Lockfile Serialization**: `Global\CyberVPSInstallCoordinatorLock` + `cybervps-install.lock` prevent duplicate concurrent installations cleanly (`BLOCKED_DUPLICATE`).
2. **Detached Worker Isolation**: Once the user clicks `YES — INSTALL & CONNECT`, actual staging and config deployment run in an independent `--install-worker <install-tx.json>` process whose lifetime is decoupled from the WinForms UI window.
3. **Transactional Backup & Rollback**: Prior `universal-agent.py` and `config.json` files are copied to `.bak` before overwrite. If installation fails or the user cancels (`cancel.flag`), previous files are restored (`ROLLED_BACK` / `FAILED_RECOVERABLE`).
4. **Graceful Close / Alt+F4 Prompt**: Closing the GUI during active installation asks:
   - **Yes**: Continue installation in background (closes UI immediately while `--install-worker` finishes and cleans up).
   - **No**: Cancel safely (writes `cancel.flag`, triggers rollback, closes UI).
   - **Cancel**: Return to live installation progress.
