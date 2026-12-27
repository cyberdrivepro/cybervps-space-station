# Microsoft Security Intelligence False-Positive Submission Guide (Phase 14)

If Microsoft Defender or SmartScreen flags a legitimately built and Authenticode-signed CyberVPS release binary, submit the exact artifact to Microsoft for analyst review rather than instructing users to disable Defender.

## Pre-Submission Checklist
1. Build release installers on a clean CI runner with valid EV/OV Authenticode code signing (`build-windows-installers.ps1 -RequireSigned`).
2. Verify `Get-AuthenticodeSignature` returns `Valid` and SHA-256 matches `dist/windows/checksums.sha256` and `dist/windows/release-manifest.json`.
3. Confirm no obfuscators, packed stubs, `WScript.Shell` droppers, or Defender-exclusion scripts exist in the submission.

## Submission Procedure
1. Portal: https://www.microsoft.com/en-us/wdsi/filesubmission
2. Select **Software developer** -> **Incorrectly detected as malware/malicious**.
3. Attach the exact signed `.exe` / `.msi` file alongside its SHA-256 from `dist/windows/checksums.sha256`, product homepage (`https://github.com/cyberdrivepro/cybervps-space-station`), and Microsoft Security Essentials / Defender definition version observed during scan.
4. Track submission status and verify clean `MpCmdRun.exe -SignatureUpdate` + rescan once cleared.
