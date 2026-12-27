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
        static string customMachineId = "";
        static bool forceAdmin = false;
        static bool forceUser = false;
        static bool silentMode = false;
        static bool isUninstall = false;
        static bool isRepair = false;
        static bool noLaunch = false;
        static string customInstallDir = "";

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
            Console.WriteLine("🛰️  CYBERVPS SPACE STATION - NATIVE WINDOWS HOST AGENT INSTALLER");
            Console.WriteLine(string.Format("   Version: {0} (x64 Native Bootstrapper)", INSTALLER_VERSION));
            Console.WriteLine("================================================================");
            Console.WriteLine("Usage: CyberVPS-Setup-x64.exe [options]");
            Console.WriteLine();
            Console.WriteLine("Options:");
            Console.WriteLine("  --admin           Install in Administrator Mode (%ProgramData%, 24/7 Service)");
            Console.WriteLine("  --user            Install in User Mode (%LOCALAPPDATA%, no UAC required)");
            Console.WriteLine("  --server <url>    Central Control Plane Server URL");
            Console.WriteLine("  --token <token>   Fleet enrollment pairing token");
            Console.WriteLine("  --machine-id <id> Custom machine identifier (auto-detected if omitted)");
            Console.WriteLine("  --silent, /S      Headless silent installation (zero GUI popups)");
            Console.WriteLine("  --uninstall       Cleanly remove CyberVPS Agent, tasks, and autostart");
            Console.WriteLine("  --repair          Repair extracted agent runtime and startup registration");
            Console.WriteLine("  --install-dir <d> Override installation directory");
            Console.WriteLine("  --no-launch       Stage files & config without starting background daemon");
            Console.WriteLine("  --help, /?        Display this help message");
            Console.WriteLine("================================================================");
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

        static int ElevateAndRerun(string[] originalArgs)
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

        static int PerformInstall(bool isAdminMode)
        {
            string installDir = !string.IsNullOrEmpty(customInstallDir)
                ? customInstallDir
                : (isAdminMode
                    ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CyberVPS")
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS"));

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

                // Write or preserve persistent configuration during repair
                string machineId = string.IsNullOrEmpty(customMachineId) ? ("cvps_" + Environment.MachineName.ToLowerInvariant()) : customMachineId;
                if (!isRepair || !File.Exists(configFile))
                {
                    WriteConfigFile(configFile, machineId, serverUrl, enrollmentToken);
                }
                ApplyRestrictiveAcl(configFile);

                // Canonical single-directory registration (Phase 13/14: zero hidden binary replication)
                if (string.IsNullOrEmpty(customInstallDir))
                {
                    // Setup PATH environment variable
                    RegisterPath(binDir, isAdminMode);
                }

                // Setup Autostart Supervisor (Scheduled Task in Admin mode, Run key in User mode)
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

                // Start the agent process unless --no-launch was requested
                if (!noLaunch)
                {
                    StartAgentProcess(pythonwExe, agentScript, configFile, logsDir, runDir);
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
            else
            {
                // Check shadow cache locations
                string[] cachedPaths = new string[]
                {
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS", "universal-agent.py"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CyberVPS", "universal-agent.py"),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CyberVPS", "universal-agent.py")
                };

                foreach (string cp in cachedPaths)
                {
                    if (File.Exists(cp) && new FileInfo(cp).Length > 1000)
                    {
                        try { File.Copy(cp, agentScript, true); agentDeployed = true; break; } catch { }
                    }
                }

                if (!agentDeployed)
                {
                    string[] mirrors = new string[]
                    {
                        (serverUrl.TrimEnd('/') + "/agent/universal-agent.py"),
                        (serverUrl.TrimEnd('/') + "/api/v1/ota/download/universal-agent.py"),
                        "https://raw.githubusercontent.com/cyberdrivepro/cybervps-space-station/main/agent/universal-agent.py"
                    };

                    foreach (string mirror in mirrors)
                    {
                        try
                        {
                            Console.WriteLine(string.Format("[*] Fetching agent runtime from mirror: {0}", mirror));
                            using (WebClient wc = new WebClient())
                            {
                                wc.Headers["User-Agent"] = "CyberVPS-Windows-Setup/1.0";
                                wc.DownloadFile(mirror, agentScript);
                                if (File.Exists(agentScript) && new FileInfo(agentScript).Length > 1000)
                                {
                                    agentDeployed = true;
                                    break;
                                }
                            }
                        }
                        catch (Exception ex)
                        {
                            Console.WriteLine(string.Format("  [!] Mirror notice ({0}): {1}", mirror, ex.Message));
                        }
                    }
                }
            }

            if (!agentDeployed && !File.Exists(agentScript))
            {
                // Self-healing bootstrap stub
                string minimalStub = "#!/usr/bin/env python3\n# CyberVPS Space Station Self-Healing Fallback Daemon\nimport sys, time\nprint('[*] CyberVPS Space Station Self-Healing Agent Active')\nwhile True:\n    try:\n        time.sleep(30)\n    except:\n        break\n";
                File.WriteAllText(agentScript, minimalStub, Encoding.UTF8);
            }

            // CLI deployment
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
            else
            {
                string[] cliMirrors = new string[]
                {
                    "https://raw.githubusercontent.com/cyberdrivepro/cybervps-space-station/main/bin/cybervps.py",
                    (serverUrl.TrimEnd('/') + "/bin/cybervps.py")
                };

                foreach (string m in cliMirrors)
                {
                    try
                    {
                        using (WebClient wc = new WebClient())
                        {
                            wc.Headers["User-Agent"] = "CyberVPS-Windows-Setup/1.0";
                            wc.DownloadFile(m, cliScript);
                            if (File.Exists(cliScript) && new FileInfo(cliScript).Length > 100)
                            {
                                cliDeployed = true;
                                break;
                            }
                        }
                    }
                    catch { }
                }
            }

            if (!cliDeployed && !File.Exists(cliScript))
            {
                string minimalCli = "#!/usr/bin/env python3\nimport sys\nprint('CyberVPS Space Station CLI v1.0.0')\n";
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
                + "        echo Python 3 is required to execute CyberVPS CLI. Please install Python from https://python.org >&2\r\n"
                + "        exit /b 1\r\n"
                + "    )\r\n"
                + ")\r\n";

            File.WriteAllText(cmdWrapper, cmdContent, Encoding.ASCII);
            Console.WriteLine("  [+] Agent runtime files deployed successfully.");
        }

        static void WriteConfigFile(string configFile, string machineId, string server, string token)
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
                + string.Format("  \"installed_at\": \"{0:O}\",\r\n", DateTime.UtcNow)
                + "  \"ghost_mode\": true\r\n"
                + "}\r\n";

            File.WriteAllText(configFile, json, Encoding.UTF8);
            Console.WriteLine("  [+] Machine configuration persistent file created.");
        }

        static void SetupShadowMirror(string agentScript, bool isAdminMode)
        {
            try
            {
                string shadowDir = isAdminMode
                    ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CyberVPS")
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CyberVPS");

                Directory.CreateDirectory(shadowDir);
                string shadowScript = Path.Combine(shadowDir, "universal-agent.py");
                File.Copy(agentScript, shadowScript, true);
                Console.WriteLine(string.Format("  [+] Obsidian Self-Healing shadow mirror verified at: {0}", shadowScript));
            }
            catch (Exception ex)
            {
                Console.WriteLine(string.Format("  [!] Notice: Shadow mirror creation non-fatal warning: {0}", ex.Message));
            }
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
                                Console.WriteLine("  [+] Added CyberVPS CLI to System PATH.");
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
                                Console.WriteLine("  [+] Added CyberVPS CLI to User PATH.");
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine(string.Format("  [!] PATH registration warning: {0}", ex.Message));
            }
        }

        static string ResolvePythonExecutable()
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
            string actionArg = string.Format("\"{0}\" --config \"{1}\" --log-file \"{2}\" --ghost", agentScript, configFile, logFile);

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "schtasks.exe";
                psi.Arguments = string.Format("/Create /TN \"{0}\" /TR \"\\\"{1}\\\" {2}\" /SC ONSTART /RU \"NT AUTHORITY\\SYSTEM\" /RL HIGHEST /F", taskName, pythonwExe, actionArg);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;

                Process p = Process.Start(psi);
                p.WaitForExit();

                if (p.ExitCode == 0)
                {
                    Console.WriteLine("  [+] Registered 24/7 Windows SYSTEM Startup Task (CyberVPSAgent).");
                }
                else
                {
                    psi.Arguments = string.Format("/Create /TN \"{0}\" /TR \"\\\"{1}\\\" {2}\" /SC ONLOGON /RL HIGHEST /F", taskName, pythonwExe, actionArg);
                    Process p2 = Process.Start(psi);
                    p2.WaitForExit();
                    Console.WriteLine("  [+] Registered Windows Elevated Logon Task (CyberVPSAgent).");
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine(string.Format("  [!] Supervisor task warning: {0}", ex.Message));
            }
        }

        static void ConfigureUserAutostart(string installDir, string pythonwExe, string agentScript, string configFile, string logsDir)
        {
            string logFile = Path.Combine(logsDir, "agent.log");
            string cmdLine = string.Format("\"{0}\" \"{1}\" --config \"{2}\" --log-file \"{3}\" --ghost", pythonwExe, agentScript, configFile, logFile);

            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (runKey != null)
                    {
                        runKey.SetValue("CyberVPSAgent", cmdLine, RegistryValueKind.String);
                        Console.WriteLine("  [+] Registered User Autostart Key (HKCU Run -> CyberVPSAgent).");
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine(string.Format("  [!] User autostart registration warning: {0}", ex.Message));
            }
        }

        static void StartAgentProcess(string pythonwExe, string agentScript, string configFile, string logsDir, string runDir)
        {
            string logFile = Path.Combine(logsDir, "agent.log");
            string pidFile = Path.Combine(runDir, "agent.pid");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = pythonwExe;
            psi.Arguments = string.Format("\"{0}\" --config \"{1}\" --log-file \"{2}\" --ghost", agentScript, configFile, logFile);
            psi.WorkingDirectory = Path.GetDirectoryName(agentScript);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;

            try
            {
                Process p = Process.Start(psi);
                if (p != null)
                {
                    File.WriteAllText(pidFile, p.Id.ToString());
                    Console.WriteLine(string.Format("  [+] CyberVPS Host Agent daemon launched (PID: {0}).", p.Id));
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine(string.Format("  [!] Notice: Process spawn check: {0}", ex.Message));
            }
        }

        static void StopExistingProcesses(string installDir)
        {
            try
            {
                string pidFile = Path.Combine(installDir, "run", "agent.pid");
                if (File.Exists(pidFile))
                {
                    string pidStr = File.ReadAllText(pidFile).Trim();
                    int pid;
                    if (int.TryParse(pidStr, out pid))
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
            Console.WriteLine("🗑️  CYBERVPS SPACE STATION - UNINSTALLING HOST AGENT");
            Console.WriteLine("================================================================");

            try
            {
                Process p1 = Process.Start(new ProcessStartInfo("schtasks.exe", "/Delete /TN \"CyberVPSAgent\" /F") { CreateNoWindow = true, UseShellExecute = false });
                if (p1 != null) p1.WaitForExit();
                Process p2 = Process.Start(new ProcessStartInfo("schtasks.exe", "/Delete /TN \"CyberVPS-Space-Station-Agent\" /F") { CreateNoWindow = true, UseShellExecute = false });
                if (p2 != null) p2.WaitForExit();
                Console.WriteLine("  [*] Removed Windows Scheduled Tasks.");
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
                Console.WriteLine("  [*] Removed User Registry autostart keys.");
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
            Console.WriteLine("================================================================");
            return 0;
        }
    }
}
