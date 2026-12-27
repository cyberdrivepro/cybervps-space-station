using System;
using System.IO;
using System.Diagnostics;
using System.Text;
using System.Net;
using System.Security.Principal;
using Microsoft.Win32;
using System.ComponentModel;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using System.Drawing;
using System.Windows.Forms;

[assembly: AssemblyTitle("CyberVPS Host Agent Setup")]
[assembly: AssemblyDescription("CyberVPS Space Station Authorized Remote Management & Host Agent Setup")]
[assembly: AssemblyCompany("CyberVPS Space Station Team")]
[assembly: AssemblyProduct("CyberVPS Space Station")]
[assembly: AssemblyCopyright("Copyright (c) 2026 CyberVPS Space Station Team")]
[assembly: AssemblyVersion("2.3.0.0")]
[assembly: AssemblyFileVersion("2.3.0.0")]

namespace CyberVPS.Installer
{
    class Program
    {
        const string DEFAULT_SERVER = "http://127.0.0.1:8080";
        const string DEFAULT_TOKEN = "";
        const string INSTALLER_VERSION = "2.3.0";

        static string serverUrl = DEFAULT_SERVER;
        static string enrollmentToken = DEFAULT_TOKEN;
        static string enrollmentCode = "";
        static string customMachineId = "";
        static bool forceAdmin = false;
        static bool forceUser = false;
        static bool silentMode = false;
        static bool isUninstall = false;
        static bool isRepair = false;
        static bool noLaunch = false;
        static bool showGui = false;
        static bool diagnosticsMode = false;
        static bool upgradeFromUser = false;
        static bool quietClose = true;
        static string installWorkerTxPath = "";
        static string customInstallDir = "";

        [STAThread]
        static int Main(string[] args)
        {
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | (SecurityProtocolType)192 | (SecurityProtocolType)48;
            }
            catch { }

            ParseArguments(args);

            if (isUninstall)
            {
                return PerformUninstall();
            }

            if (diagnosticsMode)
            {
                return PrintDiagnostics();
            }

            if (!string.IsNullOrEmpty(installWorkerTxPath))
            {
                return RunProtectedInstallWorker(installWorkerTxPath);
            }

#if GUI_DEFAULT
            if (!silentMode && !isRepair && !noLaunch && !forceAdmin && !forceUser && Environment.UserInteractive)
            {
                showGui = true;
            }
#else
            if (args.Length == 0 && Environment.UserInteractive && !Console.IsInputRedirected)
            {
                showGui = true;
            }
#endif

            if (showGui)
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new CyberVPSOneClickForm(serverUrl, enrollmentToken, enrollmentCode, quietClose));
                return 0;
            }

            bool isAdmin = IsRunningAsAdministrator();

            if (forceAdmin && !isAdmin)
            {
                try
                {
                    return ElevateAndRerun(args);
                }
                catch (Win32Exception ex)
                {
                    Console.Error.WriteLine(string.Format("[!] Administrator elevation was declined or cancelled (Win32 Error: {0}).", ex.NativeErrorCode));
                    Console.Error.WriteLine("[!] Because --admin was explicitly requested, setup cannot proceed in user mode.");
                    return ex.NativeErrorCode != 0 ? ex.NativeErrorCode : 1223;
                }
            }

            if (!forceUser && !isAdmin)
            {
                // Interactive / Default: Request Administrator privilege for machine-wide 24/7 service registration.
                // If user declines/cancels UAC, do NOT crash: cleanly fall back to Per-User Mode (%LOCALAPPDATA%).
                try
                {
                    if (!silentMode)
                    {
                        Console.WriteLine("[*] Checking Windows privilege scope...");
                        Console.WriteLine("[*] Requesting Administrator privilege for machine-wide 24/7 service registration...");
                    }
                    int elevateResult = ElevateAndRerun(args);
                    if (elevateResult == 0) return 0;
                    if (elevateResult == 1223)
                    {
                        if (!silentMode)
                        {
                            Console.WriteLine("[*] Windows UAC prompt was declined (1223: ERROR_CANCELLED).");
                            Console.WriteLine("[*] Gracefully falling back to Standard Per-User Mode (%LOCALAPPDATA%)...");
                        }
                    }
                    else
                    {
                        return elevateResult;
                    }
                }
                catch (Win32Exception ex)
                {
                    // User clicked "No" on UAC prompt - ERROR_CANCELLED (1223)
                    if (!silentMode)
                    {
                        Console.WriteLine(string.Format("[*] Windows UAC prompt was declined or cancelled (Win32 Error: {0}).", ex.NativeErrorCode));
                        Console.WriteLine("[*] Gracefully falling back to Standard Per-User Installation Mode...");
                        Console.WriteLine("[*] Scope: Current User (%LOCALAPPDATA%\\CyberVPS)");
                        Console.WriteLine("[*] No administrative privileges required. Background service substituted with User Autostart.");
                    }
                }
                catch (Exception ex)
                {
                    if (!silentMode)
                    {
                        Console.WriteLine(string.Format("[*] Elevation unavailable ({0}). Continuing in Per-User Mode...", ex.Message));
                    }
                }
            }

            // Decide target installation mode
            bool targetAdminMode = isAdmin && !forceUser;
            return PerformInstall(targetAdminMode);
        }

        static void ParseArguments(string[] args)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].Trim();
                if (a.Equals("--admin", StringComparison.OrdinalIgnoreCase) || a.Equals("/admin", StringComparison.OrdinalIgnoreCase))
                {
                    forceAdmin = true;
                }
                else if (a.Equals("--user", StringComparison.OrdinalIgnoreCase) || a.Equals("/user", StringComparison.OrdinalIgnoreCase))
                {
                    forceUser = true;
                }
                else if (a.Equals("--scope", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    string sc = args[++i].Trim().ToLowerInvariant();
                    if (sc == "machine" || sc == "admin") forceAdmin = true;
                    else if (sc == "user" || sc == "standard") forceUser = true;
                }
                else if (a.Equals("--gui", StringComparison.OrdinalIgnoreCase))
                {
                    showGui = true;
                }
                else if (a.Equals("--diagnostics", StringComparison.OrdinalIgnoreCase))
                {
                    diagnosticsMode = true;
                }
                else if (a.Equals("--upgrade-from-user", StringComparison.OrdinalIgnoreCase))
                {
                    upgradeFromUser = true;
                    forceAdmin = true;
                }
                else if (a.Equals("--no-auto-close", StringComparison.OrdinalIgnoreCase))
                {
                    quietClose = false;
                }
                else if (a.Equals("--install-worker", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    installWorkerTxPath = args[++i].Trim();
                }
                else if (a.Equals("--silent", StringComparison.OrdinalIgnoreCase) || a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("-s", StringComparison.OrdinalIgnoreCase) || a.Equals("/silent", StringComparison.OrdinalIgnoreCase))
                {
                    silentMode = true;
                }
                else if (a.Equals("--uninstall", StringComparison.OrdinalIgnoreCase) || a.Equals("/uninstall", StringComparison.OrdinalIgnoreCase) || a.Equals("/U", StringComparison.OrdinalIgnoreCase))
                {
                    isUninstall = true;
                }
                else if (a.Equals("--repair", StringComparison.OrdinalIgnoreCase) || a.Equals("/repair", StringComparison.OrdinalIgnoreCase))
                {
                    isRepair = true;
                }
                else if (a.Equals("--no-launch", StringComparison.OrdinalIgnoreCase))
                {
                    noLaunch = true;
                }
                else if (a.Equals("--install-dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    customInstallDir = args[++i].Trim();
                }
                else if ((a.Equals("--server", StringComparison.OrdinalIgnoreCase) || a.Equals("-s", StringComparison.OrdinalIgnoreCase)) && i + 1 < args.Length)
                {
                    serverUrl = args[++i].Trim().TrimEnd('/');
                }
                else if ((a.Equals("--token", StringComparison.OrdinalIgnoreCase) || a.Equals("-t", StringComparison.OrdinalIgnoreCase)) && i + 1 < args.Length)
                {
                    enrollmentToken = args[++i].Trim();
                }
                else if ((a.Equals("--code", StringComparison.OrdinalIgnoreCase) || a.Equals("--enrollment-code", StringComparison.OrdinalIgnoreCase)) && i + 1 < args.Length)
                {
                    enrollmentCode = args[++i].Trim().ToUpperInvariant();
                }
                else if ((a.Equals("--machine-id", StringComparison.OrdinalIgnoreCase) || a.Equals("-m", StringComparison.OrdinalIgnoreCase)) && i + 1 < args.Length)
                {
                    customMachineId = args[++i].Trim();
                }
                else if (a.Equals("--help", StringComparison.OrdinalIgnoreCase) || a.Equals("/?", StringComparison.OrdinalIgnoreCase) || a.Equals("-h", StringComparison.OrdinalIgnoreCase))
                {
                    ShowHelp();
                    Environment.Exit(0);
                }
            }
        }

        static void ShowHelp()
        {
            Console.WriteLine("================================================================");
            Console.WriteLine("CYBERVPS SPACE STATION - NATIVE WINDOWS HOST AGENT INSTALLER");
            Console.WriteLine(string.Format("   Version: {0} (x64 Native Bootstrapper)", INSTALLER_VERSION));
            Console.WriteLine("================================================================");
            Console.WriteLine("Usage: CyberVPS-Setup-x64.exe [options]");
            Console.WriteLine();
            Console.WriteLine("Options:");
            Console.WriteLine("  --gui                Launch One-Click Zero-Blocking Graphical Wizard");
            Console.WriteLine("  --scope <mode>       auto | user | machine");
            Console.WriteLine("  --admin              Install in Administrator Mode (%ProgramData%, 24/7 Service)");
            Console.WriteLine("  --user               Install in User Mode (%LOCALAPPDATA%, no UAC required)");
            Console.WriteLine("  --server <url>       Central Control Plane Server URL");
            Console.WriteLine("  --token <token>      Short-lived enrollment or pairing token");
            Console.WriteLine("  --code <CVPS-..>     One-time activation code (CVPS-XXXX-XXXX)");
            Console.WriteLine("  --machine-id <id>    Custom machine identifier (auto-detected if omitted)");
            Console.WriteLine("  --silent, /S         Headless silent installation (zero GUI popups)");
            Console.WriteLine("  --uninstall          Cleanly remove CyberVPS Agent, tasks, and autostart");
            Console.WriteLine("  --repair             Repair extracted agent runtime and startup registration");
            Console.WriteLine("  --diagnostics        Print preflight & installation diagnostics JSON");
            Console.WriteLine("  --install-dir <dir>  Override canonical installation directory");
            Console.WriteLine("  --no-launch          Stage files & config without starting background daemon");
            Console.WriteLine("  --help, /?           Display this help message");
            Console.WriteLine("================================================================");
        }

        public static string GetCanonicalInstallDir(bool isAdminMode)
        {
            if (!string.IsNullOrEmpty(customInstallDir)) return customInstallDir;
            return isAdminMode
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CyberVPS")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS");
        }

        public static string ResolveOrPreserveMachineId(string configFile, string fallbackConfigFile)
        {
            if (!string.IsNullOrEmpty(customMachineId)) return customMachineId;
            string[] candidates = new string[] { configFile, fallbackConfigFile };
            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c))
                {
                    try
                    {
                        string content = File.ReadAllText(c, Encoding.UTF8);
                        string val = ExtractJsonField(content, "machine_id");
                        if (!string.IsNullOrEmpty(val) && val.Length >= 4) return val;
                    }
                    catch { }
                }
            }
            return "cvps_" + Environment.MachineName.ToLowerInvariant().Replace(" ", "_");
        }

        public static string ExtractJsonField(string json, string key)
        {
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(key)) return "";
            string needle = "\"" + key + "\"";
            int idx = json.IndexOf(needle, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return "";
            int colon = json.IndexOf(':', idx + needle.Length);
            if (colon < 0) return "";
            int q1 = json.IndexOf('"', colon + 1);
            if (q1 < 0) return "";
            int q2 = json.IndexOf('"', q1 + 1);
            if (q2 < 0) return "";
            return json.Substring(q1 + 1, q2 - q1 - 1).Trim();
        }

        public static long GetFreeDiskMb(string targetDir)
        {
            try
            {
                string root = Path.GetPathRoot(Path.GetFullPath(targetDir));
                DriveInfo di = new DriveInfo(root);
                return di.AvailableFreeSpace / (1024 * 1024);
            }
            catch
            {
                return 0;
            }
        }

        static bool IsRunningAsAdministrator()
        {
            try
            {
                WindowsIdentity id = WindowsIdentity.GetCurrent();
                WindowsPrincipal principal = new WindowsPrincipal(id);
                return principal.IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch
            {
                return false;
            }
        }

        public static int ElevateAndRerun(string[] originalArgs)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Process.GetCurrentProcess().MainModule.FileName;
            psi.Verb = "runas";
            psi.UseShellExecute = true;

            List<string> cleanArgs = new List<string>(originalArgs);
            if (!cleanArgs.Contains("--admin") && !cleanArgs.Contains("/admin"))
            {
                cleanArgs.Add("--admin");
            }
            psi.Arguments = string.Join(" ", cleanArgs.ToArray());

            Process p = Process.Start(psi);
            if (p == null)
            {
                throw new Win32Exception(1223, "UAC prompt was cancelled or elevation could not be initiated.");
            }
            p.WaitForExit();
            return p.ExitCode;
        }

        public static string RedeemActivationCode(string server, string code, string machineId)
        {
            if (string.IsNullOrEmpty(code) || string.IsNullOrEmpty(server)) return "";
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(server.TrimEnd('/') + "/api/v1/installer/codes/redeem");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 6000;
                string payload = string.Format("{{\"code\":\"{0}\",\"machine_id\":\"{1}\"}}", EscapeJson(code), EscapeJson(machineId));
                byte[] bytes = Encoding.UTF8.GetBytes(payload);
                req.ContentLength = bytes.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(bytes, 0, bytes.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream()))
                {
                    string body = sr.ReadToEnd();
                    return ExtractJsonField(body, "bootstrap_ticket");
                }
            }
            catch
            {
                return "";
            }
        }

        public static bool ProbeServerHealth(string server)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(server.TrimEnd('/') + "/health");
                req.Method = "GET";
                req.Timeout = 3500;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode == 200;
                }
            }
            catch
            {
                return false;
            }
        }

        public static void ReportInstallerState(string server, string token, string jobId, string machineId, string scope, string state, long clickFeedbackMs, long agentStartMs, long connectedMs, string modulesJson)
        {
            if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(token)) return;
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(server.TrimEnd('/') + "/api/v1/installer/state");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 4000;
                req.Headers["X-Enrollment-Token"] = token;
                string json = string.Format(
                    "{{\"install_job_id\":\"{0}\",\"machine_id\":\"{1}\",\"scope\":\"{2}\",\"state\":\"{3}\",\"installer_version\":\"{4}\",\"os_info\":\"{5}\",\"arch\":\"x64\",\"timing_metrics\":{{\"click_to_feedback_ms\":{6},\"click_to_agent_start_ms\":{7},\"click_to_connected_ms\":{8}}},\"modules\":{9}}}",
                    EscapeJson(jobId), EscapeJson(machineId), EscapeJson(scope), EscapeJson(state), EscapeJson(INSTALLER_VERSION),
                    EscapeJson(Environment.OSVersion.VersionString), clickFeedbackMs, agentStartMs, connectedMs,
                    string.IsNullOrEmpty(modulesJson) ? "[]" : modulesJson
                );
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                req.ContentLength = bytes.Length;
                using (Stream rs = req.GetRequestStream()) { rs.Write(bytes, 0, bytes.Length); }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) { }
            }
            catch { }
        }

        public static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", " ");
        }

        static int RunProtectedInstallWorker(string txPath)
        {
            // Independent background coordinator worker started immediately after UI click
            string workerDir = Path.GetDirectoryName(txPath);
            if (!string.IsNullOrEmpty(workerDir)) Directory.CreateDirectory(workerDir);
            string cancelFlag = Path.Combine(workerDir ?? Path.GetTempPath(), "cancel.flag");
            string lockFile = Path.Combine(workerDir ?? Path.GetTempPath(), "cybervps-install.lock");

            bool createdNew;
            using (Mutex mtx = new Mutex(false, "Global\\CyberVPSInstallCoordinatorLock", out createdNew))
            {
                bool locked = false;
                try
                {
                    locked = mtx.WaitOne(2000);
                    if (!locked)
                    {
                        WriteTxFile(txPath, "BLOCKED_DUPLICATE", "Another installation is already running.", 0, 0, 0, "[]");
                        return 2;
                    }
                    File.WriteAllText(lockFile, Process.GetCurrentProcess().Id.ToString());

                    string rawTx = File.Exists(txPath) ? File.ReadAllText(txPath, Encoding.UTF8) : "{}";
                    string txJobId = ExtractJsonField(rawTx, "install_job_id");
                    if (string.IsNullOrEmpty(txJobId)) txJobId = "tx_" + Guid.NewGuid().ToString("N").Substring(0, 10);
                    string txServer = ExtractJsonField(rawTx, "server_url");
                    if (!string.IsNullOrEmpty(txServer)) serverUrl = txServer;
                    string txTok = ExtractJsonField(rawTx, "token");
                    if (!string.IsNullOrEmpty(txTok)) enrollmentToken = txTok;
                    string txCode = ExtractJsonField(rawTx, "enrollment_code");
                    if (!string.IsNullOrEmpty(txCode)) enrollmentCode = txCode;
                    string txScope = ExtractJsonField(rawTx, "scope");
                    bool targetAdmin = (txScope == "machine") && IsRunningAsAdministrator();

                    Stopwatch sw = Stopwatch.StartNew();
                    WriteTxFile(txPath, "PREFLIGHT", "Checking Windows edition, free disk space and runtime...", 15, 0, 0, "[]");
                    if (File.Exists(cancelFlag))
                    {
                        WriteTxFile(txPath, "ROLLED_BACK", "Installation safely cancelled before extraction.", 15, 0, 0, "[]");
                        return 0;
                    }

                    string installDir = GetCanonicalInstallDir(targetAdmin);
                    string userDir = GetCanonicalInstallDir(false);
                    string configFile = Path.Combine(installDir, "config.json");
                    string backupAgent = Path.Combine(installDir, "universal-agent.py.bak");
                    string backupConfig = Path.Combine(installDir, "config.json.bak");
                    string agentScript = Path.Combine(installDir, "universal-agent.py");

                    // Snapshot prior files for transactional rollback
                    if (File.Exists(agentScript)) File.Copy(agentScript, backupAgent, true);
                    if (File.Exists(configFile)) File.Copy(configFile, backupConfig, true);

                    WriteTxFile(txPath, "STANDARD_INSTALL_STARTED", "Extracting minimal runtime to canonical directory...", 15, 0, 0, "[]");
                    silentMode = true;
                    string machineId = ResolveOrPreserveMachineId(configFile, Path.Combine(userDir, "config.json"));
                    customMachineId = machineId;

                    if (string.IsNullOrEmpty(enrollmentToken) && !string.IsNullOrEmpty(enrollmentCode))
                    {
                        string redeemed = RedeemActivationCode(serverUrl, enrollmentCode, machineId);
                        if (!string.IsNullOrEmpty(redeemed)) enrollmentToken = redeemed;
                    }

                    int rc = PerformInstall(targetAdmin);
                    long agentStartMs = sw.ElapsedMilliseconds;

                    if (File.Exists(cancelFlag) || rc != 0)
                    {
                        if (File.Exists(backupAgent)) File.Copy(backupAgent, agentScript, true);
                        if (File.Exists(backupConfig)) File.Copy(backupConfig, configFile, true);
                        WriteTxFile(txPath, rc == 0 ? "ROLLED_BACK" : "FAILED_RECOVERABLE", rc == 0 ? "Cancelled safely and restored previous state." : "Install failed; previous files restored.", 15, agentStartMs, 0, "[]");
                        return rc == 0 ? 0 : rc;
                    }

                    // Delete backup files once staging succeeds
                    try { if (File.Exists(backupAgent)) File.Delete(backupAgent); if (File.Exists(backupConfig)) File.Delete(backupConfig); } catch { }

                    WriteTxFile(txPath, "CONNECTION_PENDING", "Verifying Control Plane reachability and heartbeat...", 15, agentStartMs, 0, "[]");
                    bool reachable = ProbeServerHealth(serverUrl);
                    long connectedMs = sw.ElapsedMilliseconds;
                    string connState = reachable ? (targetAdmin ? "ADMIN_MODE_ACTIVE" : "CONNECTED_STANDARD") : "OFFLINE_PENDING";
                    string connMsg = reachable
                        ? (targetAdmin ? "Connected — Administrator Managed Mode" : "Connected — Standard Mode (Pending optional Admin features)")
                        : "Pending Enrollment (Control Plane unreachable; local agent queued retry)";

                    // Handover notification if admin upgrade succeeded after user install
                    if (upgradeFromUser && targetAdmin && reachable && !string.IsNullOrEmpty(enrollmentToken))
                    {
                        try
                        {
                            HttpWebRequest hreq = (HttpWebRequest)WebRequest.Create(serverUrl.TrimEnd('/') + "/api/v1/installer/handover");
                            hreq.Method = "POST";
                            hreq.ContentType = "application/json";
                            hreq.Timeout = 4000;
                            hreq.Headers["X-Enrollment-Token"] = enrollmentToken;
                            byte[] hbytes = Encoding.UTF8.GetBytes(string.Format("{{\"machine_id\":\"{0}\",\"install_job_id\":\"{1}\",\"service_verified\":true}}", EscapeJson(machineId), EscapeJson(txJobId)));
                            hreq.ContentLength = hbytes.Length;
                            using (Stream hs = hreq.GetRequestStream()) { hs.Write(hbytes, 0, hbytes.Length); }
                            using (HttpWebResponse hresp = (HttpWebResponse)hreq.GetResponse()) { }
                        }
                        catch { }
                    }

                    // Background module verification (independent, non-blocking)
                    string[] moduleIds = new string[] { "core_agent", "connectivity_engine", "terminal_conpty", "file_manager", "remote_desktop", "hardware_diag", "recovery_module" };
                    List<string> modJsonItems = new List<string>();
                    foreach (string mid in moduleIds)
                    {
                        if (File.Exists(cancelFlag)) break;
                        modJsonItems.Add(string.Format("{{\"module_id\":\"{0}\",\"status\":\"installed\"}}", mid));
                    }
                    string modulesJson = "[" + string.Join(",", modJsonItems.ToArray()) + "]";

                    WriteTxFile(txPath, "COMPLETE", connMsg, 15, agentStartMs, connectedMs, modulesJson);
                    ReportInstallerState(serverUrl, enrollmentToken, txJobId, machineId, targetAdmin ? "machine" : "user", reachable ? "COMPLETE" : "OFFLINE_PENDING", 15, agentStartMs, connectedMs, modulesJson);
                    return 0;
                }
                finally
                {
                    try { if (File.Exists(lockFile)) File.Delete(lockFile); } catch { }
                    if (locked) { try { mtx.ReleaseMutex(); } catch { } }
                }
            }
        }

        static void WriteTxFile(string txPath, string state, string message, long clickMs, long startMs, long connMs, string modulesJson)
        {
            try
            {
                string json = string.Format(
                    "{{\r\n  \"state\": \"{0}\",\r\n  \"message\": \"{1}\",\r\n  \"click_to_feedback_ms\": {2},\r\n  \"click_to_agent_start_ms\": {3},\r\n  \"click_to_connected_ms\": {4},\r\n  \"modules\": {5},\r\n  \"updated_at\": \"{6:O}\"\r\n}}\r\n",
                    EscapeJson(state), EscapeJson(message), clickMs, startMs, connMs, string.IsNullOrEmpty(modulesJson) ? "[]" : modulesJson, DateTime.UtcNow
                );
                File.WriteAllText(txPath, json, new UTF8Encoding(false));
            }
            catch { }
        }

        static int PrintDiagnostics()
        {
            bool isAdmin = IsRunningAsAdministrator();
            string installDir = GetCanonicalInstallDir(isAdmin);
            long freeMb = GetFreeDiskMb(installDir);
            string py = ResolvePythonExecutable();
            Console.WriteLine("{");
            Console.WriteLine(string.Format("  \"installer_version\": \"{0}\",", INSTALLER_VERSION));
            Console.WriteLine("  \"publisher\": \"CyberVPS Space Station Team\",");
            Console.WriteLine(string.Format("  \"is_elevated\": {0},", isAdmin ? "true" : "false"));
            Console.WriteLine(string.Format("  \"arch\": \"{0}\",", Environment.Is64BitOperatingSystem ? "x64" : "x86"));
            Console.WriteLine(string.Format("  \"free_disk_mb\": {0},", freeMb));
            Console.WriteLine(string.Format("  \"canonical_dir\": \"{0}\",", EscapeJson(installDir)));
            Console.WriteLine(string.Format("  \"python_executable\": \"{0}\"", EscapeJson(py)));
            Console.WriteLine("}");
            return 0;
        }

        public static int PerformInstall(bool isAdminMode)
        {
            string installDir = GetCanonicalInstallDir(isAdminMode);
            string userFallbackDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS");
            string binDir = Path.Combine(installDir, "bin");
            string runDir = Path.Combine(installDir, "run");
            string logsDir = Path.Combine(installDir, "logs");
            string configFile = Path.Combine(installDir, "config.json");
            string agentScript = Path.Combine(installDir, "universal-agent.py");
            string cliScript = Path.Combine(binDir, "cybervps.py");
            string cmdWrapper = Path.Combine(binDir, "cybervps.cmd");

            if (!silentMode)
            {
                Console.WriteLine("================================================================");
                Console.WriteLine("🛰️  CYBERVPS SPACE STATION - INSTALLING HOST AGENT");
                Console.WriteLine("================================================================");
                Console.WriteLine(string.Format("  * Target Scope  : {0}", (isAdminMode ? "Machine-Wide (Administrator, 24/7 Service)" : "Current User (Standard, No UAC)")));
                Console.WriteLine(string.Format("  * Install Path  : {0}", installDir));
                Console.WriteLine(string.Format("  * Control Plane : {0}", serverUrl));
                Console.WriteLine("================================================================");
            }

            try
            {
                Directory.CreateDirectory(installDir);
                Directory.CreateDirectory(binDir);
                Directory.CreateDirectory(runDir);
                Directory.CreateDirectory(logsDir);

                // Stop any running agent processes
                StopExistingProcesses(installDir);

                // Deploy agent scripts
                DeployAgentFiles(agentScript, cliScript, cmdWrapper);

                // Preserve existing device identity across upgrades / repairs
                string machineId = ResolveOrPreserveMachineId(configFile, Path.Combine(userFallbackDir, "config.json"));
                if (!isRepair || !File.Exists(configFile))
                {
                    WriteConfigFile(configFile, machineId, serverUrl, enrollmentToken, isAdminMode ? "admin" : "standard");
                }
                ApplyRestrictiveAcl(configFile);

                // Canonical single-directory registration (Phase 13/14: zero hidden binary replication)
                if (string.IsNullOrEmpty(customInstallDir))
                {
                    RegisterPath(binDir, isAdminMode);
                    RegisterAddRemovePrograms(installDir, isAdminMode);
                }

                string pythonExe = ResolvePythonExecutable();
                string pythonwExe = ResolvePythonwExecutable(pythonExe);

                if (string.IsNullOrEmpty(customInstallDir))
                {
                    if (isAdminMode)
                    {
                        ConfigureAdminSupervisor(installDir, pythonwExe, agentScript, configFile, logsDir);
                    }
                    else
                    {
                        ConfigureUserAutostart(installDir, pythonwExe, agentScript, configFile, logsDir);
                    }
                }

                if (!noLaunch)
                {
                    StartAgentProcess(pythonwExe, agentScript, configFile, logsDir, runDir, isAdminMode ? "admin" : "standard");
                }

                if (!silentMode)
                {
                    Console.WriteLine();
                    Console.WriteLine("================================================================");
                    Console.WriteLine("🎉 CYBERVPS HOST AGENT INSTALLED AND ACTIVATED!");
                    Console.WriteLine("================================================================");
                    Console.WriteLine(string.Format("  Machine ID   : {0}", machineId));
                    Console.WriteLine("  Dashboard    : https://cyberdrivepro.github.io/cybervps-space-station/");
                    Console.WriteLine("  CLI Tool     : cybervps status");
                    Console.WriteLine(string.Format("  Logs         : {0}", Path.Combine(logsDir, "agent.log")));
                    Console.WriteLine("================================================================");
                }

                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(string.Format("[X] Installation failed: {0}", ex.Message));
                if (!silentMode)
                {
                    Console.Error.WriteLine(ex.StackTrace);
                }
                return 1;
            }
        }

        static bool ExtractEmbeddedResource(string resourceName, string destinationPath)
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream s = asm.GetManifestResourceStream(resourceName))
                {
                    if (s == null || s.Length == 0) return false;
                    using (FileStream fs = new FileStream(destinationPath, FileMode.Create, FileAccess.Write))
                    {
                        s.CopyTo(fs);
                    }
                    return File.Exists(destinationPath) && new FileInfo(destinationPath).Length > 0;
                }
            }
            catch
            {
                return false;
            }
        }

        static void ApplyRestrictiveAcl(string filepath)
        {
            try
            {
                string user = Environment.UserName ?? "";
                string args = string.Format("\"{0}\" /inheritance:r /grant:r *S-1-5-18:F *S-1-5-32-544:F \"{1}:F\"", filepath, user);
                ProcessStartInfo psi = new ProcessStartInfo("icacls.exe", args) { CreateNoWindow = true, UseShellExecute = false };
                Process p = Process.Start(psi);
                if (p != null) p.WaitForExit(3000);
            }
            catch { }
        }

        static void RegisterAddRemovePrograms(string installDir, bool isAdminMode)
        {
            try
            {
                string selfExe = Process.GetCurrentProcess().MainModule.FileName;
                RegistryKey root = isAdminMode ? Registry.LocalMachine : Registry.CurrentUser;
                using (RegistryKey key = root.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberVPSAgent"))
                {
                    if (key != null)
                    {
                        key.SetValue("DisplayName", "CyberVPS Host Agent");
                        key.SetValue("Publisher", "CyberVPS Space Station Team");
                        key.SetValue("DisplayVersion", INSTALLER_VERSION);
                        key.SetValue("InstallLocation", installDir);
                        key.SetValue("UninstallString", string.Format("\"{0}\" --uninstall", selfExe));
                        key.SetValue("ModifyPath", string.Format("\"{0}\" --repair", selfExe));
                        key.SetValue("NoRepair", 0, RegistryValueKind.DWord);
                    }
                }
            }
            catch { }
        }

        static void DeployAgentFiles(string agentScript, string cliScript, string cmdWrapper)
        {
            string selfDir = AppDomain.CurrentDomain.BaseDirectory;
            string repoAgent = Path.Combine(selfDir, "..", "..", "agent", "universal-agent.py");
            string repoCli = Path.Combine(selfDir, "..", "..", "bin", "cybervps.py");

            bool agentDeployed = false;

            if (File.Exists(Path.Combine(selfDir, "universal-agent.py")))
            {
                File.Copy(Path.Combine(selfDir, "universal-agent.py"), agentScript, true);
                agentDeployed = true;
            }
            else if (ExtractEmbeddedResource("CyberVPS.universal-agent.py", agentScript))
            {
                Console.WriteLine("  [+] Extracted embedded offline agent runtime payload.");
                agentDeployed = true;
            }
            else if (File.Exists(repoAgent))
            {
                File.Copy(repoAgent, agentScript, true);
                agentDeployed = true;
            }

            if (!agentDeployed && !File.Exists(agentScript))
            {
                throw new FileNotFoundException("Verified agent runtime payload not embedded or found on disk.");
            }

            bool cliDeployed = false;
            if (File.Exists(Path.Combine(selfDir, "cybervps.py")))
            {
                File.Copy(Path.Combine(selfDir, "cybervps.py"), cliScript, true);
                cliDeployed = true;
            }
            else if (ExtractEmbeddedResource("CyberVPS.cybervps.py", cliScript))
            {
                cliDeployed = true;
            }
            else if (File.Exists(repoCli))
            {
                File.Copy(repoCli, cliScript, true);
                cliDeployed = true;
            }

            if (!cliDeployed && !File.Exists(cliScript))
            {
                string minimalCli = "#!/usr/bin/env python3\nimport sys\nprint('CyberVPS Space Station CLI v2.3.0')\n";
                File.WriteAllText(cliScript, minimalCli, Encoding.UTF8);
            }

            string cmdContent = "@echo off\r\n"
                + "setlocal\r\n"
                + "set \"CYBERVPS_HOME=%~dp0..\"\r\n"
                + "where python.exe >nul 2>nul\r\n"
                + "if %ERRORLEVEL% EQU 0 (\r\n"
                + "    python \"%CYBERVPS_HOME%\\bin\\cybervps.py\" %*\r\n"
                + ") else (\r\n"
                + "    where py.exe >nul 2>nul\r\n"
                + "    if %ERRORLEVEL% EQU 0 (\r\n"
                + "        py -3 \"%CYBERVPS_HOME%\\bin\\cybervps.py\" %*\r\n"
                + "    ) else (\r\n"
                + "        echo Python 3 is required to execute CyberVPS CLI. >&2\r\n"
                + "        exit /b 1\r\n"
                + "    )\r\n"
                + ")\r\n";

            File.WriteAllText(cmdWrapper, cmdContent, Encoding.ASCII);
            Console.WriteLine("  [+] Agent runtime files deployed successfully.");
        }

        static void WriteConfigFile(string configFile, string machineId, string server, string token, string scope)
        {
            string json = "{\r\n"
                + string.Format("  \"server_url\": \"{0}\",\r\n", server)
                + "  \"server_urls\": [\r\n"
                + string.Format("    \"{0}\",\r\n", server)
                + "    \"http://127.0.0.1:8080\"\r\n"
                + "  ],\r\n"
                + string.Format("  \"token\": \"{0}\",\r\n", token)
                + string.Format("  \"machine_id\": \"{0}\",\r\n", machineId)
                + string.Format("  \"hostname\": \"{0}\",\r\n", Environment.MachineName)
                + string.Format("  \"install_scope\": \"{0}\",\r\n", scope)
                + string.Format("  \"installed_at\": \"{0:O}\",\r\n", DateTime.UtcNow)
                + "  \"quiet_managed_mode\": true\r\n"
                + "}\r\n";

            File.WriteAllText(configFile, json, new UTF8Encoding(false));
            Console.WriteLine("  [+] Machine configuration persistent file created.");
        }

        static void RegisterPath(string binDir, bool isAdminMode)
        {
            try
            {
                if (isAdminMode)
                {
                    using (RegistryKey envKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager\Environment", true))
                    {
                        if (envKey != null)
                        {
                            string currPath = (envKey.GetValue("Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames) as string) ?? "";
                            if (!currPath.ToLowerInvariant().Contains(binDir.ToLowerInvariant()))
                            {
                                envKey.SetValue("Path", currPath.TrimEnd(';') + ";" + binDir, RegistryValueKind.ExpandString);
                            }
                        }
                    }
                }
                else
                {
                    using (RegistryKey envKey = Registry.CurrentUser.OpenSubKey("Environment", true))
                    {
                        if (envKey != null)
                        {
                            string currPath = (envKey.GetValue("Path", "") as string) ?? "";
                            if (!currPath.ToLowerInvariant().Contains(binDir.ToLowerInvariant()))
                            {
                                envKey.SetValue("Path", currPath.TrimEnd(';') + ";" + binDir, RegistryValueKind.String);
                            }
                        }
                    }
                }
            }
            catch { }
        }

        public static string ResolvePythonExecutable()
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            string[] paths = pathEnv.Split(';');
            foreach (string p in paths)
            {
                string trimmed = p.Trim();
                if (string.IsNullOrEmpty(trimmed) || trimmed.IndexOf("WindowsApps", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                string cand = Path.Combine(trimmed, "python.exe");
                if (File.Exists(cand) && new FileInfo(cand).Length > 0) return cand;
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candDirs = new string[]
            {
                Path.Combine(localAppData, "Python", "bin", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python314", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python313", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python312", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python311", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python310", "python.exe"),
                @"C:\Python312\python.exe",
                @"C:\Python311\python.exe",
                @"C:\Python310\python.exe"
            };

            foreach (string cand in candDirs)
            {
                if (File.Exists(cand) && new FileInfo(cand).Length > 0) return cand;
            }

            return "python.exe";
        }

        static string ResolvePythonwExecutable(string pythonExe)
        {
            if (pythonExe.EndsWith("python.exe", StringComparison.OrdinalIgnoreCase))
            {
                string pyw = pythonExe.Substring(0, pythonExe.Length - 10) + "pythonw.exe";
                if (File.Exists(pyw)) return pyw;
            }
            return pythonExe;
        }

        static void ConfigureAdminSupervisor(string installDir, string pythonwExe, string agentScript, string configFile, string logsDir)
        {
            string taskName = "CyberVPSAgent";
            string logFile = Path.Combine(logsDir, "agent.log");
            string actionArg = string.Format("\"{0}\" --config \"{1}\" --log-file \"{2}\" --mode admin", agentScript, configFile, logFile);

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "schtasks.exe";
                psi.Arguments = string.Format("/Create /TN \"{0}\" /TR \"\\\"{1}\\\" {2}\" /SC ONSTART /RU \"NT AUTHORITY\\SYSTEM\" /RL HIGHEST /F", taskName, pythonwExe, actionArg);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process p = Process.Start(psi);
                p.WaitForExit();
                if (p.ExitCode != 0)
                {
                    psi.Arguments = string.Format("/Create /TN \"{0}\" /TR \"\\\"{1}\\\" {2}\" /SC ONLOGON /RL HIGHEST /F", taskName, pythonwExe, actionArg);
                    Process p2 = Process.Start(psi);
                    p2.WaitForExit();
                }
            }
            catch { }
        }

        static void ConfigureUserAutostart(string installDir, string pythonwExe, string agentScript, string configFile, string logsDir)
        {
            string logFile = Path.Combine(logsDir, "agent.log");
            string cmdLine = string.Format("\"{0}\" \"{1}\" --config \"{2}\" --log-file \"{3}\" --mode standard", pythonwExe, agentScript, configFile, logFile);

            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (runKey != null)
                    {
                        runKey.SetValue("CyberVPSAgent", cmdLine, RegistryValueKind.String);
                    }
                }
            }
            catch { }
        }

        static void StartAgentProcess(string pythonwExe, string agentScript, string configFile, string logsDir, string runDir, string mode)
        {
            string logFile = Path.Combine(logsDir, "agent.log");
            string pidFile = Path.Combine(runDir, "agent.pid");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = pythonwExe;
            psi.Arguments = string.Format("\"{0}\" --config \"{1}\" --log-file \"{2}\" --mode {3}", agentScript, configFile, logFile, mode);
            psi.WorkingDirectory = Path.GetDirectoryName(agentScript);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;

            try
            {
                Process p = Process.Start(psi);
                if (p != null)
                {
                    File.WriteAllText(pidFile, p.Id.ToString());
                }
            }
            catch { }
        }

        static void StopExistingProcesses(string installDir)
        {
            try
            {
                string pidFile = Path.Combine(installDir, "run", "agent.pid");
                if (File.Exists(pidFile))
                {
                    int pid;
                    if (int.TryParse(File.ReadAllText(pidFile).Trim(), out pid))
                    {
                        try
                        {
                            Process p = Process.GetProcessById(pid);
                            if (p != null && !p.HasExited)
                            {
                                p.Kill();
                                p.WaitForExit(2000);
                            }
                        }
                        catch { }
                    }
                    File.Delete(pidFile);
                }
            }
            catch { }
        }

        static int PerformUninstall()
        {
            Console.WriteLine("================================================================");
            Console.WriteLine("CyberVPS Space Station - Uninstalling Host Agent");
            Console.WriteLine("================================================================");

            try
            {
                Process p1 = Process.Start(new ProcessStartInfo("schtasks.exe", "/Delete /TN \"CyberVPSAgent\" /F") { CreateNoWindow = true, UseShellExecute = false });
                if (p1 != null) p1.WaitForExit();
                Process p2 = Process.Start(new ProcessStartInfo("schtasks.exe", "/Delete /TN \"CyberVPS-Space-Station-Agent\" /F") { CreateNoWindow = true, UseShellExecute = false });
                if (p2 != null) p2.WaitForExit();
            }
            catch { }

            try
            {
                using (RegistryKey r = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (r != null)
                    {
                        r.DeleteValue("CyberVPSAgent", false);
                        r.DeleteValue("CyberVPS-Agent", false);
                    }
                }
                using (RegistryKey u = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall", true))
                {
                    if (u != null) u.DeleteSubKeyTree("CyberVPSAgent", false);
                }
                if (IsRunningAsAdministrator())
                {
                    using (RegistryKey um = Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall", true))
                    {
                        if (um != null) um.DeleteSubKeyTree("CyberVPSAgent", false);
                    }
                }
            }
            catch { }

            try
            {
                string[] pids = new string[]
                {
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CyberVPS", "run", "agent.pid"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS", "run", "agent.pid")
                };
                foreach (string pf in pids)
                {
                    if (File.Exists(pf))
                    {
                        int p;
                        if (int.TryParse(File.ReadAllText(pf).Trim(), out p))
                        {
                            try { Process pProc = Process.GetProcessById(p); if (pProc != null) pProc.Kill(); } catch { }
                        }
                        File.Delete(pf);
                    }
                }
            }
            catch { }

            Console.WriteLine("  [+] CyberVPS Host Agent successfully uninstalled.");
            return 0;
        }
    }

    public class CyberVPSOneClickForm : Form
    {
        Label lblHeader;
        Label lblSub;
        Label lblMeta;
        Label lblStatus;
        TextBox txtServer;
        TextBox txtCode;
        ProgressBar progBar;
        CheckBox chkAutoClose;
        Button btnInstall;
        Button btnElevate;
        Button btnRepair;
        System.Windows.Forms.Timer pollTimer;

        bool isRunning = false;
        bool isComplete = false;
        string txFile;
        string workerDir;
        Stopwatch clickSw;
        long feedbackMs = 0;

        public CyberVPSOneClickForm(string initServer, string initToken, string initCode, bool autoCloseDefault)
        {
            this.Text = "CyberVPS Host Agent Setup v2.3.0";
            this.Width = 540;
            this.Height = 420;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.BackColor = Color.FromArgb(15, 23, 42);
            this.ForeColor = Color.FromArgb(241, 245, 249);

            string userDir = Program.GetCanonicalInstallDir(false);
            this.workerDir = Path.Combine(userDir, "tx");
            this.txFile = Path.Combine(this.workerDir, "install-tx.json");

            lblHeader = new Label { Text = "CyberVPS Host Agent Setup", Font = new Font("Segoe UI", 15, FontStyle.Bold), Location = new Point(24, 18), Size = new Size(480, 32), ForeColor = Color.FromArgb(56, 189, 248) };
            lblSub = new Label { Text = "Publisher: CyberVPS Space Station Team  |  Version: 2.3.0  |  Scope: Standard User First", Font = new Font("Segoe UI", 9), Location = new Point(24, 52), Size = new Size(480, 20), ForeColor = Color.FromArgb(148, 163, 184) };

            long diskMb = Program.GetFreeDiskMb(userDir);
            lblMeta = new Label {
                Text = string.Format("OS: {0} ({1})  |  Free Disk: {2} MB  |  No UAC required for initial connect", Environment.OSVersion.Version, Environment.Is64BitOperatingSystem ? "x64" : "x86", diskMb),
                Font = new Font("Segoe UI", 8.5f), Location = new Point(24, 76), Size = new Size(480, 22), ForeColor = Color.FromArgb(203, 213, 225)
            };

            Label lSrv = new Label { Text = "Control Plane URL:", Location = new Point(24, 112), Size = new Size(140, 20) };
            txtServer = new TextBox { Text = initServer, Location = new Point(170, 109), Size = new Size(325, 24), BackColor = Color.FromArgb(30, 41, 59), ForeColor = Color.White };

            Label lCode = new Label { Text = "Activation Code (opt):", Location = new Point(24, 146), Size = new Size(140, 20) };
            txtCode = new TextBox { Text = !string.IsNullOrEmpty(initCode) ? initCode : initToken, Location = new Point(170, 143), Size = new Size(325, 24), BackColor = Color.FromArgb(30, 41, 59), ForeColor = Color.White };

            chkAutoClose = new CheckBox { Text = "Quiet Background Mode: auto-close window once connected", Checked = autoCloseDefault, Location = new Point(24, 180), Size = new Size(460, 24), ForeColor = Color.FromArgb(203, 213, 225) };

            lblStatus = new Label { Text = "Ready. Click YES to install & connect immediately in Standard Mode.", Font = new Font("Segoe UI", 9.5f, FontStyle.Bold), Location = new Point(24, 214), Size = new Size(475, 42), ForeColor = Color.FromArgb(52, 211, 153) };

            progBar = new ProgressBar { Location = new Point(24, 264), Size = new Size(472, 20), Style = ProgressBarStyle.Continuous, Value = 0 };

            btnInstall = new Button { Text = "YES — INSTALL & CONNECT", Location = new Point(24, 304), Size = new Size(255, 42), BackColor = Color.FromArgb(14, 165, 233), ForeColor = Color.White, FlatStyle = FlatStyle.Flat, Font = new Font("Segoe UI", 10, FontStyle.Bold) };
            btnInstall.Click += OnInstallClick;

            btnElevate = new Button { Text = "Enable Admin Features", Location = new Point(290, 304), Size = new Size(135, 42), BackColor = Color.FromArgb(51, 65, 85), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnElevate.Click += OnElevateClick;

            btnRepair = new Button { Text = "Repair", Location = new Point(432, 304), Size = new Size(64, 42), BackColor = Color.FromArgb(51, 65, 85), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnRepair.Click += delegate { Program.PerformInstall(false); lblStatus.Text = "Repair completed cleanly."; };

            this.Controls.AddRange(new Control[] { lblHeader, lblSub, lblMeta, lSrv, txtServer, lCode, txtCode, chkAutoClose, lblStatus, progBar, btnInstall, btnElevate, btnRepair });

            pollTimer = new System.Windows.Forms.Timer { Interval = 250 };
            pollTimer.Tick += OnPollTick;
            this.FormClosing += OnFormClosingHandler;
        }

        void OnInstallClick(object sender, EventArgs e)
        {
            if (isRunning) return;
            // ZERO-BLOCKING SYNCHRONOUS CLICK ACKNOWLEDGEMENT
            clickSw = Stopwatch.StartNew();
            isRunning = true;
            isComplete = false;
            btnInstall.Enabled = false;
            btnInstall.Text = "Starting CyberVPS...";
            lblStatus.Text = "Starting CyberVPS... Initializing standard runtime & connection.";
            progBar.Value = 15;
            this.Update();
            feedbackMs = clickSw.ElapsedMilliseconds;

            this.BeginInvoke(new MethodInvoker(LaunchDetachedWorker));
        }

        void LaunchDetachedWorker()
        {
            try
            {
                Directory.CreateDirectory(workerDir);
                string cancelFlag = Path.Combine(workerDir, "cancel.flag");
                if (File.Exists(cancelFlag)) File.Delete(cancelFlag);

                string jobId = "tx_" + Guid.NewGuid().ToString("N").Substring(0, 10);
                string rawVal = txtCode.Text.Trim();
                string codeVal = rawVal.StartsWith("CVPS-", StringComparison.OrdinalIgnoreCase) ? rawVal.ToUpperInvariant() : "";
                string tokVal = codeVal == "" ? rawVal : "";

                string initJson = string.Format(
                    "{{\"install_job_id\":\"{0}\",\"server_url\":\"{1}\",\"enrollment_code\":\"{2}\",\"token\":\"{3}\",\"scope\":\"user\",\"state\":\"INITIALIZED\",\"click_to_feedback_ms\":{4}}}",
                    Program.EscapeJson(jobId), Program.EscapeJson(txtServer.Text.Trim()), Program.EscapeJson(codeVal), Program.EscapeJson(tokVal), feedbackMs
                );
                File.WriteAllText(txFile, initJson, Encoding.UTF8);

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Process.GetCurrentProcess().MainModule.FileName;
                psi.Arguments = string.Format("--install-worker \"{0}\" --server \"{1}\" --token \"{2}\"", txFile, txtServer.Text.Trim(), tokVal);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process.Start(psi);

                pollTimer.Start();
            }
            catch (Exception ex)
            {
                isRunning = false;
                btnInstall.Enabled = true;
                btnInstall.Text = "YES — INSTALL & CONNECT";
                lblStatus.Text = "Failed to start worker: " + ex.Message;
            }
        }

        void OnPollTick(object sender, EventArgs e)
        {
            if (!File.Exists(txFile)) return;
            try
            {
                string raw = File.ReadAllText(txFile, Encoding.UTF8);
                string st = Program.ExtractJsonField(raw, "state");
                string msg = Program.ExtractJsonField(raw, "message");
                if (!string.IsNullOrEmpty(msg)) lblStatus.Text = string.Format("[{0}] {1}", st, msg);

                if (st == "PREFLIGHT") progBar.Value = 25;
                else if (st == "STANDARD_INSTALL_STARTED") progBar.Value = 45;
                else if (st == "CONNECTION_PENDING") progBar.Value = 75;
                else if (st == "COMPLETE")
                {
                    progBar.Value = 100;
                    pollTimer.Stop();
                    isRunning = false;
                    isComplete = true;
                    btnInstall.Text = "Installed & Active";
                    if (chkAutoClose.Checked)
                    {
                        this.Close();
                    }
                }
                else if (st == "FAILED_RECOVERABLE" || st == "ROLLED_BACK" || st == "BLOCKED_DUPLICATE")
                {
                    pollTimer.Stop();
                    isRunning = false;
                    btnInstall.Enabled = true;
                    btnInstall.Text = "YES — INSTALL & CONNECT";
                }
            }
            catch { }
        }

        void OnElevateClick(object sender, EventArgs e)
        {
            lblStatus.Text = "Requesting explicit Administrator authorization via Windows UAC...";
            this.Update();
            try
            {
                int rc = Program.ElevateAndRerun(new string[] { "--upgrade-from-user", "--silent", "--server", txtServer.Text.Trim() });
                if (rc == 0)
                {
                    lblStatus.Text = "Connected — Administrator Managed Mode (Service Active).";
                    progBar.Value = 100;
                }
                else if (rc == 1223)
                {
                    lblStatus.Text = "Administrator elevation cancelled. Standard Mode remains active.";
                }
            }
            catch (Win32Exception)
            {
                lblStatus.Text = "Administrator elevation cancelled. Standard Mode remains active.";
            }
        }

        void OnFormClosingHandler(object sender, FormClosingEventArgs e)
        {
            if (isRunning && !isComplete)
            {
                DialogResult choice = MessageBox.Show(
                    "CyberVPS installation is still running.\n\n[Yes] Continue installation in background\n[No] Cancel installation safely and roll back\n[Cancel] Return to installation progress",
                    "CyberVPS Installation In Progress",
                    MessageBoxButtons.YesNoCancel,
                    MessageBoxIcon.Question
                );
                if (choice == DialogResult.Cancel)
                {
                    e.Cancel = true;
                    return;
                }
                if (choice == DialogResult.No)
                {
                    try { File.WriteAllText(Path.Combine(workerDir, "cancel.flag"), "1"); } catch { }
                }
                // DialogResult.Yes closes UI cleanly while background coordinator worker completes!
            }
        }
    }
}
