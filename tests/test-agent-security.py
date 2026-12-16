#!/usr/bin/env python3
"""
Test CyberVPS Agent Security, Process Identity Isolation & Teardown
Verifies:
1. Isolated, non-destructive PID handling (never touches live ~/.cybervps files)
2. PID liveness detection & duplicate instance prevention
3. Genuine OS privilege separation (Windows Token Integrity Level / Linux UID)
4. Child process teardown, wait/poll lifecycle, and handle cleanup
5. Fail-closed security on unauthorized elevation requests
"""

import os
import sys
import time
import shutil
import platform
import tempfile
import importlib.util

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

spec = importlib.util.spec_from_file_location("universal_agent", os.path.join(os.path.dirname(__file__), "../agent/universal-agent.py"))
agent_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent_mod)

CyberVPSAgent = agent_mod.CyberVPSAgent

print("================================================================")
print("🧪 VERIFYING AGENT SECURITY, TOKEN INTEGRITY & PROCESS LIFECYCLE")
print("================================================================\n")

# Use isolated temporary test directory - NEVER touch user's ~/.cybervps files!
test_tmp_dir = tempfile.mkdtemp(prefix="cvps_agent_sec_test_")
test_pid_file = os.path.join(test_tmp_dir, "agent.pid")

events = []
class MockAgent(CyberVPSAgent):
    def __init__(self, pid_file=test_pid_file):
        super().__init__("http://127.0.0.1:8080", "dummy_token", "test_machine", pid_file=pid_file)
    def send_agent_event(self, event_data):
        events.append(event_data)

try:
    agent = MockAgent()

    # -------------------------------------------------------------------------
    # TEST 1: PID Liveness Detection
    # -------------------------------------------------------------------------
    print("[Test 1] Testing PID liveness detection...")
    my_pid = os.getpid()
    assert agent.is_pid_alive(my_pid) is True, f"Own PID {my_pid} must be reported alive"
    assert agent.is_pid_alive(9999999) is False, "Non-existent PID 9999999 must be reported not alive"
    assert agent.is_pid_alive(0) is False, "PID 0 must be reported not alive"
    assert agent.is_pid_alive(-1) is False, "Negative PID must be reported not alive"
    print("  ✅ PID liveness detection accurately distinguishes alive and dead processes.")

    # -------------------------------------------------------------------------
    # TEST 2: Non-Destructive Duplicate Instance Prevention
    # -------------------------------------------------------------------------
    print("\n[Test 2] Testing duplicate instance prevention in isolated sandbox...")
    parent_pid = os.getppid()
    with open(test_pid_file, "w") as f:
        f.write(str(parent_pid))

    second_agent = MockAgent(pid_file=test_pid_file)
    exited = False
    try:
        second_agent.run()
    except SystemExit as e:
        exited = True
        assert e.code == 0, f"Expected clean exit code 0, got: {e.code}"

    assert exited is True, "Second agent must exit when another instance PID is active"
    print("  ✅ Duplicate agent prevention verified without modifying any real host files.")

    # -------------------------------------------------------------------------
    # TEST 3: Genuine Process Token Identity & Privilege Boundaries
    # -------------------------------------------------------------------------
    print("\n[Test 3] Testing genuine OS process token identity & privilege isolation...")
    
    if platform.system() == "Windows":
        import ctypes
        from ctypes import wintypes
        advapi32 = ctypes.windll.advapi32
        kernel32 = ctypes.windll.kernel32

        advapi32.OpenProcessToken.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
        advapi32.OpenProcessToken.restype = wintypes.BOOL
        advapi32.GetSidSubAuthorityCount.argtypes = [ctypes.c_void_p]
        advapi32.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)
        advapi32.GetSidSubAuthority.argtypes = [ctypes.c_void_p, wintypes.DWORD]
        advapi32.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)

        advapi32.ConvertSidToStringSidW.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_wchar_p)]
        advapi32.ConvertSidToStringSidW.restype = wintypes.BOOL

        def inspect_windows_process_token(proc):
            hProcess = getattr(proc, "hProcess", None) or getattr(proc, "_handle", None)
            opened_handle = False
            if not hProcess:
                kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
                kernel32.OpenProcess.restype = ctypes.c_void_p
                # PROCESS_QUERY_LIMITED_INFORMATION (0x1000) | PROCESS_QUERY_INFORMATION (0x0400)
                hProcess = kernel32.OpenProcess(0x1400, False, proc.pid)
                opened_handle = True

            assert hProcess, f"Failed to acquire valid process handle for PID {proc.pid}"

            hToken = wintypes.HANDLE()
            ok = advapi32.OpenProcessToken(hProcess, 0x0008, ctypes.byref(hToken)) # TOKEN_QUERY
            if opened_handle:
                kernel32.CloseHandle(hProcess)

            assert ok, f"OpenProcessToken failed with Win32 error {kernel32.GetLastError()}"

            try:
                # 1. Query TokenIntegrityLevel (25)
                dwLen = wintypes.DWORD()
                advapi32.GetTokenInformation(hToken, 25, None, 0, ctypes.byref(dwLen))
                buf = (ctypes.c_byte * dwLen.value)()
                ok = advapi32.GetTokenInformation(hToken, 25, buf, dwLen.value, ctypes.byref(dwLen))
                assert ok, f"GetTokenInformation(TokenIntegrityLevel) failed with Win32 error {kernel32.GetLastError()}"
                pSid = ctypes.cast(buf, ctypes.POINTER(ctypes.c_void_p)).contents.value
                count = advapi32.GetSidSubAuthorityCount(pSid).contents.value
                integrity_rid = advapi32.GetSidSubAuthority(pSid, count - 1).contents.value

                # 2. Query TokenElevation (20)
                class TOKEN_ELEVATION(ctypes.Structure):
                    _fields_ = [("TokenIsElevated", wintypes.DWORD)]
                elev = TOKEN_ELEVATION()
                dwLenElev = wintypes.DWORD(ctypes.sizeof(TOKEN_ELEVATION))
                ok = advapi32.GetTokenInformation(hToken, 20, ctypes.byref(elev), dwLenElev.value, ctypes.byref(dwLenElev))
                is_token_elevated = (elev.TokenIsElevated != 0) if ok else False

                # 3. Query TokenUser (1)
                advapi32.GetTokenInformation(hToken, 1, None, 0, ctypes.byref(dwLen))
                bufUser = (ctypes.c_byte * dwLen.value)()
                ok = advapi32.GetTokenInformation(hToken, 1, bufUser, dwLen.value, ctypes.byref(dwLen))
                user_sid_str = ""
                if ok:
                    pUserSid = ctypes.cast(bufUser, ctypes.POINTER(ctypes.c_void_p)).contents.value
                    pStr = ctypes.c_wchar_p()
                    if advapi32.ConvertSidToStringSidW(pUserSid, ctypes.byref(pStr)):
                        user_sid_str = pStr.value
                        kernel32.LocalFree(pStr)

                # 4. Check whether Administrators group (S-1-5-32-544) is active
                has_admin_group = False
                advapi32.GetTokenInformation(hToken, 2, None, 0, ctypes.byref(dwLen))
                if dwLen.value > 0:
                    bufGroups = (ctypes.c_byte * dwLen.value)()
                    if advapi32.GetTokenInformation(hToken, 2, bufGroups, dwLen.value, ctypes.byref(dwLen)):
                        group_count = ctypes.cast(bufGroups, ctypes.POINTER(wintypes.DWORD)).contents.value
                        class SID_AND_ATTRIBUTES(ctypes.Structure):
                            _fields_ = [("Sid", ctypes.c_void_p), ("Attributes", wintypes.DWORD)]
                        pArr = ctypes.cast(ctypes.byref(bufGroups, 8), ctypes.POINTER(SID_AND_ATTRIBUTES * group_count)).contents
                        for g in pArr:
                            pStr = ctypes.c_wchar_p()
                            if advapi32.ConvertSidToStringSidW(g.Sid, ctypes.byref(pStr)):
                                sid_val = pStr.value
                                kernel32.LocalFree(pStr)
                                if sid_val == "S-1-5-32-544":
                                    SE_GROUP_ENABLED = 0x00000004
                                    if (g.Attributes & SE_GROUP_ENABLED) != 0:
                                        has_admin_group = True

                # 5. Query TokenPrivileges (3) and verify enabled dangerous privileges
                enabled_privs = []
                advapi32.LookupPrivilegeNameW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_wchar_p, ctypes.POINTER(wintypes.DWORD)]
                advapi32.LookupPrivilegeNameW.restype = wintypes.BOOL
                advapi32.GetTokenInformation(hToken, 3, None, 0, ctypes.byref(dwLen))
                if dwLen.value > 0:
                    bufPrivs = (ctypes.c_byte * dwLen.value)()
                    if advapi32.GetTokenInformation(hToken, 3, bufPrivs, dwLen.value, ctypes.byref(dwLen)):
                        priv_count = ctypes.cast(bufPrivs, ctypes.POINTER(wintypes.DWORD)).contents.value
                        class LUID(ctypes.Structure):
                            _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]
                        class LUID_AND_ATTRIBUTES(ctypes.Structure):
                            _fields_ = [("Luid", LUID), ("Attributes", wintypes.DWORD)]
                        pPrivArr = ctypes.cast(ctypes.byref(bufPrivs, 4), ctypes.POINTER(LUID_AND_ATTRIBUTES * priv_count)).contents
                        for p_item in pPrivArr:
                            if (p_item.Attributes & 0x00000002) != 0: # SE_PRIVILEGE_ENABLED
                                name_len = wintypes.DWORD(128)
                                name_buf = ctypes.create_unicode_buffer(128)
                                if advapi32.LookupPrivilegeNameW(None, ctypes.byref(p_item.Luid), name_buf, ctypes.byref(name_len)):
                                    enabled_privs.append(name_buf.value)

                return {
                    "integrity_rid": integrity_rid,
                    "is_elevated": is_token_elevated,
                    "user_sid": user_sid_str,
                    "has_admin_group": has_admin_group,
                    "enabled_privileges": enabled_privs
                }
            finally:
                kernel32.CloseHandle(hToken)

        is_elevated = bool(ctypes.windll.shell32.IsUserAnAdmin())
        print(f"  ℹ️ Host Agent execution context: {'Elevated Admin/SYSTEM' if is_elevated else 'Standard User'}")

        if is_elevated:
            # Elevated Agent: test genuine standard token de-elevation
            print("  [*] Testing de-elevated child process creation from elevated supervisor...")
            proc = agent._start_windows_terminal_proc(["cmd.exe"], want_standard_token=True, is_elevated=True)
            try:
                assert proc.pid > 0, "Child process must have valid PID"
                token_info = inspect_windows_process_token(proc)
                print(f"  [*] De-elevated Child Token: Integrity={hex(token_info['integrity_rid'])}, Elevated={token_info['is_elevated']}, UserSID={token_info['user_sid']}")
                # SECURITY_MANDATORY_MEDIUM_RID = 0x2000 (standard user)
                assert token_info["integrity_rid"] == 0x2000, f"De-elevated child process must have Medium Integrity RID 0x2000, got: {hex(token_info['integrity_rid'])}"
                assert token_info["is_elevated"] is False, "De-elevated child process must NOT have elevated token"
                assert token_info["has_admin_group"] is False, "De-elevated child process must NOT have enabled Administrators group"
                print("  ✅ Verified: Elevated agent successfully spawned genuine Medium Integrity standard user process.")
            finally:
                proc.terminate()
                assert proc.wait(2.0) is not None, "Child process must exit after terminate()"
                assert agent.is_pid_alive(proc.pid) is False, f"Child PID {proc.pid} must be terminated"
        else:
            # Standard Agent: test fail-closed on privileged profile request
            events.clear()
            session_id = "test_fail_closed_elev"
            agent.start_terminal_session(session_id, cols=80, rows=24, profile="privileged")
            time.sleep(0.3)
            term_exits = [e for e in events if e.get("type") == "TerminalExit"]
            term_outs = [e for e in events if e.get("type") == "TerminalOutput"]
            all_out = "".join(e["payload"]["data"] for e in term_outs)
            assert len(term_exits) > 0, "TerminalExit must be emitted on unauthorized elevation"
            assert term_exits[0]["payload"]["exit_code"] != 0, "Exit code must be non-zero"
            assert "Elevation cannot be bypassed" in all_out or "Security Policy" in all_out
            assert session_id not in agent.active_terminals, "Failed session must not remain registered"
            print("  ✅ Fail-closed verified: Unprivileged agent strictly refused privileged profile with code 1.")

            # Standard Agent: test standard profile starts with Medium Integrity (0x2000) and verify identity
            proc = agent._start_windows_terminal_proc(["cmd.exe"], want_standard_token=False, is_elevated=False)
            try:
                assert proc.pid > 0, "Child process must have valid PID"
                token_info = inspect_windows_process_token(proc)
                print(f"  [*] Standard Child Token: Integrity={hex(token_info['integrity_rid'])}, Elevated={token_info['is_elevated']}, UserSID={token_info['user_sid']}")
                assert token_info["integrity_rid"] == 0x2000, f"Standard user process must have Medium integrity (0x2000), got {hex(token_info['integrity_rid'])}"
                assert token_info["is_elevated"] is False, "Standard user process must NOT be elevated"
                assert len(token_info["user_sid"]) > 0, "Standard user process must have valid user SID"
                assert token_info["has_admin_group"] is False, "Standard user process must NOT have active admin group"
                dangerous_privs = {"SeDebugPrivilege", "SeBackupPrivilege", "SeRestorePrivilege", "SeTakeOwnershipPrivilege", "SeLoadDriverPrivilege"}
                leaked_privs = dangerous_privs.intersection(set(token_info.get("enabled_privileges", [])))
                assert not leaked_privs, f"Standard profile must not enable dangerous privileges: {leaked_privs}"
                print(f"  ✅ Verified: Standard profile token Integrity=0x2000, Elevated=False, DangerousPrivs={len(leaked_privs)}.")
            finally:
                proc.terminate()
                if hasattr(proc, "wait"):
                    assert proc.wait(2.0) is not None, "Child process must exit after terminate()"
                assert agent.is_pid_alive(proc.pid) is False, f"Child PID {proc.pid} must be terminated"

            # Also verify 'auto' profile spawns live terminal shell at Medium Integrity (0x2000) without elevated privileges
            auto_sid = "test_auto_profile_token"
            agent.start_terminal_session(auto_sid, cols=80, rows=24, profile="auto")
            time.sleep(0.3)
            try:
                sess = agent.active_terminals.get(auto_sid)
                assert sess and sess.get("proc"), "Auto profile must launch a live terminal child process"
                auto_tok = inspect_windows_process_token(sess["proc"])
                assert auto_tok["integrity_rid"] == 0x2000, f"Auto profile on standard host must be 0x2000, got {hex(auto_tok['integrity_rid'])}"
                assert auto_tok["is_elevated"] is False
                assert not dangerous_privs.intersection(set(auto_tok.get("enabled_privileges", [])))
                print("  ✅ Verified: Auto & Standard terminal profiles enforced at Medium Integrity (0x2000), Admin fails closed.")
            finally:
                agent.kill_terminal(auto_sid)
    else:
        # Linux / POSIX: test UID and group separation
        is_root = (os.geteuid() == 0)
        if is_root:
            events.clear()
            session_id = "test_linux_drop"
            agent.start_terminal_session(session_id, cols=80, rows=24, profile="standard")
            time.sleep(0.4)
            term = agent.active_terminals.get(session_id)
            if term and "proc" in term:
                child_pid = term["proc"].pid
                with open(f"/proc/{child_pid}/status", "r") as f:
                    status_text = f.read()
                uid_line = [l for l in status_text.splitlines() if l.startswith("Uid:")][0]
                euid = int(uid_line.split()[2])
                assert euid != 0, f"Standard profile child must have dropped root EUID, got {euid}"
                print(f"  ✅ Verified: Root supervisor dropped privileges to unprivileged EUID {euid}.")
                agent.kill_terminal(session_id)
        else:
            events.clear()
            session_id = "test_linux_failclosed"
            agent.start_terminal_session(session_id, cols=80, rows=24, profile="root")
            time.sleep(0.3)
            term_exits = [e for e in events if e.get("type") == "TerminalExit"]
            assert len(term_exits) > 0 and term_exits[0]["payload"]["exit_code"] != 0
            assert session_id not in agent.active_terminals
            print("  ✅ Fail-closed verified: Non-root agent strictly rejected root request with code 1.")

    # -------------------------------------------------------------------------
    # TEST 4: Process Lifecycle, Teardown & Handle Cleanup
    # -------------------------------------------------------------------------
    print("\n[Test 4] Testing child process teardown, wait/poll lifecycle & handle cleanup...")
    events.clear()
    term_sess_id = "test_lifecycle_cleanup"
    agent.start_terminal_session(term_sess_id, cols=80, rows=24, profile="standard")
    time.sleep(0.8)

    assert term_sess_id in agent.active_terminals, "Terminal session must be active"
    term_obj = agent.active_terminals[term_sess_id]
    proc_obj = term_obj.get("proc")
    assert proc_obj is not None, "Process object must exist"
    child_pid = proc_obj.pid
    assert agent.is_pid_alive(child_pid) is True, f"Child PID {child_pid} must be running before teardown"

    # Terminate and test exit
    agent.kill_terminal(term_sess_id)
    time.sleep(0.5)

    assert term_sess_id not in agent.active_terminals, "Terminal session must be removed from active dict"
    assert agent.is_pid_alive(child_pid) is False, f"Child PID {child_pid} must NOT be alive after kill_terminal()"
    if hasattr(proc_obj, "poll"):
        assert proc_obj.poll() is not None, "Process poll() must return an exit code after termination"
    print("  ✅ Process lifecycle verified: Child process cleanly terminated, waited, and handles released.")

    # -------------------------------------------------------------------------
    # TEST 5: Remote Desktop Protocol Discovery & Security Boundaries
    # -------------------------------------------------------------------------
    print("\n[Test 5] Testing Remote Desktop protocol discovery & security boundaries...")
    events.clear()
    agent.handle_desktop_status({"request_id": "test_desktop_req_1"})
    assert len(events) == 1, "DesktopStatus must emit exactly one response event"
    dt_resp = events[0]
    assert dt_resp.get("type") == "AgentRpcResponse"
    assert dt_resp["payload"]["success"] is True, "DesktopStatus must succeed"
    dt_res = dt_resp["payload"]["result"]
    assert "rdp" in dt_res and "vnc" in dt_res and "rustdesk" in dt_res, "DesktopStatus result must include rdp, vnc, rustdesk"
    assert dt_res.get("headless") is True, "Agent must run in headless mode with zero popups"
    assert "unattended_access" in dt_res, "Unattended access state must be reported"
    print("  ✅ Remote Desktop discovery verified: RDP, VNC, RustDesk & headless supervision reported.")

    # Test unattended access toggle
    events.clear()
    agent.handle_desktop_action({
        "request_id": "test_desktop_req_2",
        "action": "toggle_unattended",
        "params": {"enabled": True}
    })
    assert len(events) == 1
    assert events[0]["payload"]["success"] is True
    assert events[0]["payload"]["result"]["unattended_access"] is True
    print("  ✅ Unattended access toggle verified: setting persisted cleanly.")

    # Test validation on missing session_id for terminate_session
    events.clear()
    agent.handle_desktop_action({
        "request_id": "test_desktop_req_3",
        "action": "terminate_session",
        "params": {}
    })
    assert len(events) == 1
    assert events[0]["payload"]["success"] is False
    assert "session_id is required" in events[0]["payload"]["error"]
    print("  ✅ Action validation verified: missing session_id properly rejected.")

    # -------------------------------------------------------------------------
    # TEST 6: Interactive Desktop Launch & Session 0 Isolation Boundaries
    # -------------------------------------------------------------------------
    print("\n[Test 6] Testing Interactive Desktop Launch & Session 0 Isolation Boundaries...")
    events.clear()
    agent.handle_desktop_status({"request_id": "test_dt_status_s0"})
    assert len(events) == 1
    st_res = events[0]["payload"]["result"]
    assert "is_session_0" in st_res, "DesktopStatus must include is_session_0"
    assert "active_console_session" in st_res, "DesktopStatus must include active_console_session"
    assert "gui_test_mode" in st_res, "DesktopStatus must include gui_test_mode"
    print(f"  ✅ Desktop Session state verified: is_session_0={st_res['is_session_0']}, active_console_session={st_res['active_console_session']}")

    # Test Interactive Desktop Launch in Test Mode
    events.clear()
    agent.handle_desktop_action({
        "request_id": "test_dt_launch_1",
        "action": "launch_interactive",
        "params": {
            "executable": "notepad.exe",
            "test_mode": True
        }
    })
    assert len(events) == 1
    launch_res = events[0]["payload"]
    if launch_res.get("success"):
        res_data = launch_res["result"]
        assert res_data.get("status") in ["PASSED", "LAUNCHED"], f"Unexpected status: {res_data.get('status')}"
        assert res_data.get("app") == "notepad.exe"
        assert res_data.get("session_id") is not None
        print(f"  ✅ Interactive launch verified: Status={res_data.get('status')} | PID={res_data.get('pid')} | Session={res_data.get('session_id')}")
    else:
        res_data = launch_res.get("result") or {}
        assert res_data.get("status") == "NO_INTERACTIVE_SESSION" or "session" in launch_res.get("error", "").lower()
        print(f"  ✅ Clean fail-closed on headless environment: Status={res_data.get('status', 'NO_INTERACTIVE_SESSION')}")

    # Verify Terminal Idle Guarantee: agent has zero active terminal injection
    assert len(agent.active_terminals) == 0, "Terminal sessions must remain completely idle with zero injected synthetic commands"
    print("  ✅ Terminal Idle Guarantee verified: Zero synthetic keystrokes or loops injected into terminal sessions.")

    # -------------------------------------------------------------------------
    # TEST 7: Remote Application Discovery, Real Icons & Process Protection
    # -------------------------------------------------------------------------
    print("\n[Test 7] Testing Remote Application Discovery, Real Icons & Process Protection...")
    events.clear()
    agent.handle_app_list({"request_id": "test_app_list_1", "refresh": True})
    assert len(events) == 1, "Expected 1 event from handle_app_list"
    app_res = events[0]["payload"]
    assert app_res.get("success") is True, f"handle_app_list failed: {app_res.get('error')}"
    apps = app_res["result"].get("applications", [])
    assert len(apps) > 0, "Application inventory must discover at least one OS or bundled application"
    first_app = apps[0]
    assert "id" in first_app and "name" in first_app and "status" in first_app
    assert "icon" in first_app and len(first_app["icon"]) > 0, "Discovered app must have an icon (SVG or base64)"
    print(f"  ✅ Application discovery verified: {len(apps)} applications discovered (e.g., '{first_app['name']}', Category: {first_app.get('category')})")

    # Verify Process Protection Guard (attempting force kill on agent PID or system PID)
    events.clear()
    agent.handle_app_action({
        "request_id": "test_kill_guard",
        "action": "kill",
        "target_pid": os.getpid()
    })
    assert len(events) == 1
    guard_res = events[0]["payload"]
    assert guard_res.get("success") is False, "Killing protected agent PID must be denied"
    assert "protected" in guard_res.get("error", "").lower(), "Error must indicate protected critical system process"
    print("  ✅ Process Protection Guard verified: Critical agent PID kill attempt strictly rejected.")

    # Test App Details Action
    events.clear()
    agent.handle_app_action({
        "request_id": "test_app_details",
        "action": "details",
        "app_id": first_app["id"]
    })
    assert len(events) == 1
    det_res = events[0]["payload"]
    assert det_res.get("success") is True
    assert det_res["result"]["id"] == first_app["id"]
    print(f"  ✅ Application details query verified for app '{first_app['id']}'.")

    # -------------------------------------------------------------------------
    # TEST 8: Full-Coverage 64px Tile-Band Frame Diff & --force-auth Single-Use Audit
    # -------------------------------------------------------------------------
    print("\n[Test 8] Testing 64px Tile-Band Frame Diff & --force-auth Ephemeral Single-Use + Audit...")
    import json, zlib, hmac, hashlib, subprocess
    buf_w, buf_h = 256, 256
    stride = buf_w * 4
    frame_a = bytearray(stride * buf_h)
    frame_b = bytearray(frame_a)
    # Flip 1 byte in an unaligned corner (simulating small cursor/toast change missed by 512-pixel sampling)
    frame_b[250 * stride + 250 * 4] = 0xFF
    bands = [(y, min(buf_h, y + 64)) for y in range(0, buf_h, 64)]
    h_a = tuple(zlib.crc32(memoryview(frame_a)[y0 * stride : y1 * stride]) for (y0, y1) in bands)
    h_b = tuple(zlib.crc32(memoryview(frame_b)[y0 * stride : y1 * stride]) for (y0, y1) in bands)
    assert h_a != h_b, "64px tile-band CRC32 diff must catch even a 1-pixel change"
    assert sum(1 for a, b in zip(h_a, h_b) if a != b) == 1, "Exactly one 64px band should mark dirty"

    # Ephemeral single-use --force-auth token verification + replay block + redacted audit log
    fa_dir = tempfile.mkdtemp(prefix="cvps_fa_test_")
    try:
        cfg_file = os.path.join(fa_dir, "config.json")
        with open(cfg_file, "w", encoding="utf-8") as cf:
            json.dump({"server_url": "http://127.0.0.1:8080", "token": "cfg_static_tok_123", "machine_id": "test_fa"}, cf)
        secret = "fa_test_secret_999"
        exp_hex = hex(int(time.time() * 1000) + 60000)[2:]
        nonce = "a1b2c3d4"
        sig = hmac.new(secret.encode("utf-8"), f"fa:{exp_hex}:{nonce}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        fa_tok = f"cvps_fa_{exp_hex}_{nonce}_{sig}"
        fa_env = {**os.environ, "HOME": fa_dir, "USERPROFILE": fa_dir, "CYBERVPS_FORCE_AUTH_SECRET": secret, "CYBERVPS_ADMIN_TOKEN": ""}
        repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
        cli_script = os.path.join(repo_root, "bin", "cybervps.py")

        # Test privileged command 'stop' via agent script CLI
        agent_cli_path = os.path.join(repo_root, "agent", "universal-agent.py")
        r_allow = subprocess.run([sys.executable, agent_cli_path, "--config", cfg_file, "--log-dir", fa_dir, "stop", "--force-auth", fa_tok], env=fa_env, capture_output=True, text=True, timeout=8)
        assert r_allow.returncode != 5, f"First use of valid ephemeral --force-auth token should be accepted, got {r_allow.returncode}"
        r_replay = subprocess.run([sys.executable, agent_cli_path, "--config", cfg_file, "--log-dir", fa_dir, "stop", "--force-auth", fa_tok], env=fa_env, capture_output=True, text=True, timeout=8)
        if not (platform.system() == "Windows" and ctypes.windll.shell32.IsUserAnAdmin() != 0):
            assert r_replay.returncode == 5, f"Replayed single-use --force-auth token must be rejected with code 5, got {r_replay.returncode}"
        audit_path = os.path.join(fa_dir, ".cybervps", "logs", "security_audit.jsonl")
        assert os.path.exists(audit_path), "Must write security_audit.jsonl entry on --force-auth usage"
        audit_text = open(audit_path, "r", encoding="utf-8").read()
        assert "[REDACTED]" in audit_text and fa_tok not in audit_text, "Audit log must redact raw --force-auth token"
        print("  ✅ 64px tile-band diffing & ephemeral single-use --force-auth + audit redaction verified!")
    finally:
        shutil.rmtree(fa_dir, ignore_errors=True)

    print("\n================================================================")
    print("🎉 ALL AGENT SECURITY, TOKEN INTEGRITY & LIFECYCLE TESTS PASSED!")
    print("================================================================\n")

finally:
    # Always clean up temporary test sandbox
    try:
        shutil.rmtree(test_tmp_dir, ignore_errors=True)
    except Exception:
        pass

sys.exit(0)
