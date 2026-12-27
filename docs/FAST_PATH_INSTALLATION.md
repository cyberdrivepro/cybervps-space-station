# Fast-Path Installation & Synchronous Click Response (Phase 17)

Implemented in `installers/windows/CyberVPS-Setup.cs` (`CyberVPSOneClickForm.OnInstallClick` + `DeployAgentFiles`).

## Non-Blocking Guarantees
- **Pre-Bundled Offline Payloads**: Both `agent/universal-agent.py` and `bin/cybervps.py` are compiled directly into `.NET` embedded resources (`CyberVPS.universal-agent.py`, `CyberVPS.cybervps.py`) inside every setup EXE. No network downloads are required to deploy core agent files.
- **Zero Blocking Before Click Feedback**: `OnInstallClick` sets button/label state (`Starting CyberVPS...`), calls `this.Update()`, records `Stopwatch` elapsed time (`click_to_feedback_ms`), and schedules `LaunchDetachedWorker()` asynchronously via `BeginInvoke`.
- **Headless Worker Execution**: `--install-worker` executes with `CreateNoWindow = true` and `pythonw.exe` when available so no console or PowerShell window flashes during setup or normal background runtime.
- **Truthful Connectivity States**: `CONNECTED_STANDARD` / `ADMIN_MODE_ACTIVE` are reported only after probing `/health` and reporting real timing metrics; offline hosts enter `OFFLINE_PENDING` rather than showing simulated success.
