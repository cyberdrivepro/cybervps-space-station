<#
.SYNOPSIS
    Generates the official self-contained CyberVPS-Host-Agent-x64.msi Windows Installer package.
.DESCRIPTION
    Uses makecab.exe + Windows Installer COM APIs to create an enterprise .msi database
    with an embedded CAB stream (universal-agent.py, cybervps.py, cybervps.cmd, msi-bootstrap.ps1),
    valid 64-bit SummaryInformation, Upgrade table, and CustomAction scheduling.
#>

param(
    [string]$OutputPath = (Join-Path $PSScriptRoot "..\..\dist\windows\CyberVPS-Host-Agent-x64.msi"),
    [string]$Version = "2.3.0",
    [ValidateSet("x64", "arm64")]
    [string]$Arch = "x64",
    [ValidateSet("Machine", "User")]
    [string]$Context = "Machine"
)

$ErrorActionPreference = 'Stop'

$outDir = Split-Path $OutputPath -Parent
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}
if (Test-Path $OutputPath) {
    Remove-Item $OutputPath -Force
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$agentSrc = Join-Path $repoRoot "agent\universal-agent.py"
$cliSrc = Join-Path $repoRoot "bin\cybervps.py"
if (-not (Test-Path $agentSrc)) { throw "Missing agent source: $agentSrc" }
if (-not (Test-Path $cliSrc)) { throw "Missing CLI source: $cliSrc" }

$stageDir = Join-Path $env:TEMP ("cvps_msi_stage_" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

Write-Host "================================================================"
Write-Host "🛰️  BUILDING CYBERVPS HOST AGENT WINDOWS INSTALLER (.MSI)"
Write-Host "================================================================"
Write-Host "  * Target File : $OutputPath"
Write-Host "  * Version     : $Version ($Arch Native MSI + Embedded CAB)"
Write-Host "================================================================"

$wi = $null
$db = $null

function Execute-Sql($database, [string]$sql) {
    try {
        $view = $database.OpenView($sql)
        $view.Execute()
        $view.Close()
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($view) | Out-Null
    } catch {
        Write-Error "Failed to execute SQL: $sql - Error: $_"
        throw
    }
}

try {
    # 0. STAGE FILES & BUILD EMBEDDED MICROSOFT CABINET (agent.cab)
    $stageAgent = Join-Path $stageDir "universal-agent.py"
    $stageCli = Join-Path $stageDir "cybervps.py"
    $stageCmd = Join-Path $stageDir "cybervps.cmd"
    $stageBoot = Join-Path $stageDir "msi-bootstrap.ps1"
    Copy-Item $agentSrc $stageAgent -Force
    Copy-Item $cliSrc $stageCli -Force

    $cmdBody = "@echo off`r`nsetlocal`r`nset `"CYBERVPS_HOME=%~dp0..`"`r`nwhere python.exe >nul 2>nul && (python `"%CYBERVPS_HOME%\bin\cybervps.py`" %*) || (py -3 `"%CYBERVPS_HOME%\bin\cybervps.py`" %*)`r`n"
    [System.IO.File]::WriteAllText($stageCmd, $cmdBody, [System.Text.Encoding]::ASCII)

    $bootBody = @'
param([ValidateSet("install","uninstall")][string]$Mode = "install")
$ErrorActionPreference = "SilentlyContinue"
$baseDir = Split-Path $MyInvocation.MyCommand.Path -Parent
if ($Mode -eq "uninstall") {
    schtasks.exe /Delete /TN "CyberVPSAgent" /F | Out-Null
    exit 0
}
$progData = Join-Path $env:ProgramData "CyberVPS"
New-Item -ItemType Directory -Force -Path $progData, (Join-Path $progData "logs"), (Join-Path $progData "run"), (Join-Path $progData "bin") | Out-Null
Copy-Item (Join-Path $baseDir "universal-agent.py") (Join-Path $progData "universal-agent.py") -Force
if (Test-Path (Join-Path $baseDir "cybervps.py")) { Copy-Item (Join-Path $baseDir "cybervps.py") (Join-Path $progData "bin\cybervps.py") -Force }
'@
    [System.IO.File]::WriteAllText($stageBoot, $bootBody, [System.Text.Encoding]::UTF8)

    $ddfPath = Join-Path $stageDir "package.ddf"
    $cabPath = Join-Path $stageDir "agent.cab"
    $ddf = @"
.OPTION EXPLICIT
.Set CabinetNameTemplate=agent.cab
.Set DiskDirectoryTemplate=$stageDir
.Set RptFileName=$stageDir\setup.rpt
.Set InfFileName=$stageDir\setup.inf
.Set CompressionType=MSZIP
.Set Cabinet=ON
.Set Compress=ON
.Set UniqueFiles=OFF
.Set MaxDiskSize=0
"$stageAgent" AgentScriptFile
"$stageCli" CliScriptFile
"$stageCmd" CliWrapperFile
"$stageBoot" MsiBootstrapFile
"@
    [System.IO.File]::WriteAllText($ddfPath, $ddf, [System.Text.Encoding]::ASCII)
    & makecab.exe /F $ddfPath /L $stageDir | Out-Null
    if (-not (Test-Path $cabPath)) { throw "makecab.exe failed to produce embedded CAB at $cabPath" }
    $cabBytes = (Get-Item $cabPath).Length
    Write-Host "  [+] Built compressed CAB archive: agent.cab ($cabBytes bytes)"

    $agentSize = (Get-Item $stageAgent).Length
    $cliSize = (Get-Item $stageCli).Length
    $cmdSize = (Get-Item $stageCmd).Length
    $bootSize = (Get-Item $stageBoot).Length

    # 1. CREATE MSI DATABASE SCHEMA (Exact Windows Installer schema matching MS .idt column definitions)
    $wi = New-Object -ComObject WindowsInstaller.Installer
    $db = $wi.OpenDatabase($OutputPath, 3)

    Execute-Sql $db 'CREATE TABLE Property (Property CHAR(72) NOT NULL, Value LONGCHAR NOT NULL LOCALIZABLE PRIMARY KEY Property)'
    Execute-Sql $db 'CREATE TABLE Directory (Directory CHAR(72) NOT NULL, Directory_Parent CHAR(72), DefaultDir LONGCHAR NOT NULL LOCALIZABLE PRIMARY KEY Directory)'
    Execute-Sql $db 'CREATE TABLE Feature (Feature CHAR(38) NOT NULL, Feature_Parent CHAR(38), Title CHAR(64) LOCALIZABLE, Description CHAR(255) LOCALIZABLE, Display SHORT, Level SHORT NOT NULL, Directory_ CHAR(72), Attributes SHORT NOT NULL PRIMARY KEY Feature)'
    Execute-Sql $db 'CREATE TABLE Component (Component CHAR(72) NOT NULL, ComponentId CHAR(38), Directory_ CHAR(72) NOT NULL, Attributes SHORT NOT NULL, Condition LONGCHAR, KeyPath CHAR(72) PRIMARY KEY Component)'
    Execute-Sql $db 'CREATE TABLE FeatureComponents (Feature_ CHAR(38) NOT NULL, Component_ CHAR(72) NOT NULL PRIMARY KEY Feature_, Component_)'
    Execute-Sql $db 'CREATE TABLE File (File CHAR(72) NOT NULL, Component_ CHAR(72) NOT NULL, FileName LONGCHAR NOT NULL LOCALIZABLE, FileSize LONG NOT NULL, Version CHAR(72), Language CHAR(20), Attributes SHORT, Sequence LONG NOT NULL PRIMARY KEY File)'
    Execute-Sql $db 'CREATE TABLE Media (DiskId SHORT NOT NULL, LastSequence LONG NOT NULL, DiskPrompt CHAR(64) LOCALIZABLE, Cabinet CHAR(255), VolumeLabel CHAR(32), Source CHAR(32) PRIMARY KEY DiskId)'
    Execute-Sql $db 'CREATE TABLE Upgrade (UpgradeCode CHAR(38) NOT NULL, VersionMin CHAR(20), VersionMax CHAR(20), Language CHAR(255), Attributes LONG NOT NULL, Remove CHAR(255), ActionProperty CHAR(72) NOT NULL PRIMARY KEY UpgradeCode, VersionMin, VersionMax, Language, Attributes)'
    Execute-Sql $db 'CREATE TABLE CustomAction (Action CHAR(72) NOT NULL, Type SHORT NOT NULL, Source CHAR(72), Target LONGCHAR, ExtendedType LONG PRIMARY KEY Action)'
    Execute-Sql $db 'CREATE TABLE InstallExecuteSequence (Action CHAR(72) NOT NULL, Condition LONGCHAR, Sequence SHORT PRIMARY KEY Action)'
    Execute-Sql $db 'CREATE TABLE InstallUISequence (Action CHAR(72) NOT NULL, Condition LONGCHAR, Sequence SHORT PRIMARY KEY Action)'
    Execute-Sql $db 'CREATE TABLE AdminExecuteSequence (Action CHAR(72) NOT NULL, Condition LONGCHAR, Sequence SHORT PRIMARY KEY Action)'
    Execute-Sql $db 'CREATE TABLE AdvtExecuteSequence (Action CHAR(72) NOT NULL, Condition LONGCHAR, Sequence SHORT PRIMARY KEY Action)'

    # 2. PROPERTIES & UPGRADE METADATA
    $isUserCtx = ($Context -eq "User")
    $productCode = if ($isUserCtx) { "{E5B453A2-89C1-4D56-9A1B-E748B9234101}" } else { "{E5B453A2-89C1-4D56-9A1B-E748B9234001}" }
    $upgradeCode = if ($isUserCtx) { "{D4A34291-78B0-4C45-890A-F637A8123102}" } else { "{D4A34291-78B0-4C45-890A-F637A8123002}" }
    $prodTitle = if ($isUserCtx) { "CyberVPS User Agent ($Arch)" } else { "CyberVPS Host Agent ($Arch)" }

    $properties = @(
        @("ProductCode", $productCode),
        @("ProductName", $prodTitle),
        @("ProductVersion", $Version),
        @("ProductLanguage", "1033"),
        @("Manufacturer", "CyberVPS Space Station Team"),
        @("UpgradeCode", $upgradeCode),
        @("MSIINSTALLPERUSER", "1"),
        @("ARPHELPLINK", "https://cyberdrivepro.github.io/cybervps-space-station/"),
        @("ARPURLINFOABOUT", "https://github.com/cyberdrivepro/cybervps-space-station"),
        @("SecureCustomProperties", "WIX_DOWNGRADE_DETECTED;WIX_UPGRADE_DETECTED;CYBERVPS_SERVER;CYBERVPS_TOKEN"),
        @("CYBERVPS_SERVER", "http://127.0.0.1:8080")
    )
    if (-not $isUserCtx) {
        $properties += ,@("ALLUSERS", "2")
    }
    foreach ($prop in $properties) {
        Execute-Sql $db "INSERT INTO Property (Property, Value) VALUES ('$($prop[0])', '$($prop[1])')"
    }

    Execute-Sql $db "INSERT INTO Upgrade (UpgradeCode, VersionMin, VersionMax, Language, Attributes, Remove, ActionProperty) VALUES ('$upgradeCode', '0.0.0', '$Version', NULL, 257, NULL, 'WIX_UPGRADE_DETECTED')"

    # 3. DIRECTORY TREE
    Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('TARGETDIR', NULL, 'SourceDir')"
    Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('System64Folder', 'TARGETDIR', 'Sys64')"
    if ($isUserCtx) {
        Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('LocalAppDataFolder', 'TARGETDIR', 'LocalApp')"
        Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('INSTALLDIR', 'LocalAppDataFolder', 'CyberVPS')"
    } else {
        Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('ProgramFiles64Folder', 'TARGETDIR', 'PFiles64')"
        Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('INSTALLDIR', 'ProgramFiles64Folder', 'CyberVPS')"
    }
    Execute-Sql $db "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('BINDIR', 'INSTALLDIR', 'bin')"

    # 4. FEATURE & COMPONENTS
    Execute-Sql $db "INSERT INTO Feature (Feature, Feature_Parent, Title, Description, Display, Level, Directory_, Attributes) VALUES ('Complete', NULL, 'CyberVPS Host Agent', 'Installs the 24/7 background agent and CLI tools.', 1, 1, 'INSTALLDIR', 0)"

    $compCoreGuid = "{C3923180-67A9-4B34-98F1-E526B7012003}"
    $compCliGuid  = "{C3923180-67A9-4B34-98F1-E526B7012004}"
    Execute-Sql $db "INSERT INTO Component (Component, ComponentId, Directory_, Attributes, Condition, KeyPath) VALUES ('CyberVPSCoreComponent', '$compCoreGuid', 'INSTALLDIR', 256, NULL, 'AgentScriptFile')"
    Execute-Sql $db "INSERT INTO Component (Component, ComponentId, Directory_, Attributes, Condition, KeyPath) VALUES ('CyberVPSCliComponent', '$compCliGuid', 'BINDIR', 256, NULL, 'CliScriptFile')"
    Execute-Sql $db "INSERT INTO FeatureComponents (Feature_, Component_) VALUES ('Complete', 'CyberVPSCoreComponent')"
    Execute-Sql $db "INSERT INTO FeatureComponents (Feature_, Component_) VALUES ('Complete', 'CyberVPSCliComponent')"

    # 5. MEDIA & FILES (Attributes=16384 compressed inside #agent.cab)
    Execute-Sql $db "INSERT INTO Media (DiskId, LastSequence, DiskPrompt, Cabinet, VolumeLabel, Source) VALUES (1, 4, 'Disk 1', '#agent.cab', 'DISK1', NULL)"
    Execute-Sql $db "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) VALUES ('AgentScriptFile', 'CyberVPSCoreComponent', 'UNIVER~1.PY|universal-agent.py', $agentSize, '$Version', NULL, 16384, 1)"
    Execute-Sql $db "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) VALUES ('CliScriptFile', 'CyberVPSCliComponent', 'cybervps.py', $cliSize, '$Version', NULL, 16384, 2)"
    Execute-Sql $db "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) VALUES ('CliWrapperFile', 'CyberVPSCliComponent', 'cybervps.cmd', $cmdSize, '$Version', NULL, 16384, 3)"
    Execute-Sql $db "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) VALUES ('MsiBootstrapFile', 'CyberVPSCoreComponent', 'MSI-BO~1.PS1|msi-bootstrap.ps1', $bootSize, '$Version', NULL, 16384, 4)"

    # 6. EMBED agent.cab STREAM IN _Streams TABLE
    $streamView = $db.OpenView("SELECT Name, Data FROM _Streams")
    $streamView.Execute()
    $rec = $wi.CreateRecord(2)
    $rec.StringData(1) = "agent.cab"
    $rec.SetStream(2, $cabPath)
    $streamView.Modify(1, $rec) # msiViewModifyInsert = 1
    $streamView.Close()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($rec) | Out-Null
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($streamView) | Out-Null

    # 7. CUSTOM ACTIONS & SEQUENCING
    Execute-Sql $db "INSERT INTO CustomAction (Action, Type, Source, Target) VALUES ('CyberVPSInstallAction', 114, 'System64Folder', 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"[INSTALLDIR]msi-bootstrap.ps1`" -Mode install')"
    Execute-Sql $db "INSERT INTO CustomAction (Action, Type, Source, Target) VALUES ('CyberVPSUninstallAction', 114, 'System64Folder', 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"[INSTALLDIR]msi-bootstrap.ps1`" -Mode uninstall')"

    $execSeq = @(
        @("FindRelatedProducts", $null, 100),
        @("CostInitialize", $null, 800),
        @("FileCost", $null, 900),
        @("CostFinalize", $null, 1000),
        @("InstallValidate", $null, 1400),
        @("InstallInitialize", $null, 1500),
        @("ProcessComponents", $null, 1600),
        @("UnpublishFeatures", $null, 1800),
        @("RemoveFiles", $null, 3500),
        @("InstallFiles", $null, 4000),
        @("CyberVPSInstallAction", 'NOT Installed OR UPGRADINGPRODUCTCODE', 4500),
        @("CyberVPSUninstallAction", 'REMOVE="ALL"', 4600),
        @("RegisterUser", $null, 6000),
        @("RegisterProduct", $null, 6100),
        @("PublishFeatures", $null, 6300),
        @("PublishProduct", $null, 6400),
        @("RemoveExistingProducts", $null, 6500),
        @("InstallFinalize", $null, 6600)
    )
    foreach ($seq in $execSeq) {
        $cond = if ($seq[1]) { "'$($seq[1].Replace("'", "''"))'" } else { "NULL" }
        Execute-Sql $db "INSERT INTO InstallExecuteSequence (Action, Condition, Sequence) VALUES ('$($seq[0])', $cond, $($seq[2]))"
    }

    foreach ($seq in @(@("CostInitialize", $null, 800), @("FileCost", $null, 900), @("CostFinalize", $null, 1000), @("ExecuteAction", $null, 1300))) {
        Execute-Sql $db "INSERT INTO InstallUISequence (Action, Condition, Sequence) VALUES ('$($seq[0])', NULL, $($seq[2]))"
    }
    foreach ($seq in @(@("CostInitialize", $null, 800), @("FileCost", $null, 900), @("CostFinalize", $null, 1000), @("InstallValidate", $null, 1400), @("InstallInitialize", $null, 1500), @("InstallAdminPackage", $null, 3900), @("InstallFiles", $null, 4000), @("InstallFinalize", $null, 6600))) {
        Execute-Sql $db "INSERT INTO AdminExecuteSequence (Action, Condition, Sequence) VALUES ('$($seq[0])', NULL, $($seq[2]))"
    }
    foreach ($seq in @(@("CostInitialize", $null, 800), @("CostFinalize", $null, 1000), @("PublishFeatures", $null, 6300), @("PublishProduct", $null, 6400), @("InstallFinalize", $null, 6600))) {
        Execute-Sql $db "INSERT INTO AdvtExecuteSequence (Action, Condition, Sequence) VALUES ('$($seq[0])', NULL, $($seq[2]))"
    }

    # 8. SUMMARY INFORMATION STREAM (Compressed=2, 64-bit)
    $summary = $db.SummaryInformation(20)
    $packageCode = "{" + [guid]::NewGuid().ToString().ToUpper() + "}"
    $summary.Property(2) = "CyberVPS Space Station Host Agent Setup"
    $summary.Property(3) = "CyberVPS Host Agent Self-Contained $Arch MSI"
    $summary.Property(4) = "CyberVPS Space Station Team"
    $summary.Property(7) = $(if ($Arch -eq "arm64") { "Arm64;1033" } else { "x64;1033" })
    $summary.Property(9) = $packageCode
    $summary.Property(14) = 405
    $summary.Property(15) = 2 # PID_WORDCOUNT = 2 (Compressed long filenames)
    $summary.Persist()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($summary) | Out-Null

    $db.Commit()
    Write-Host "  [+] Self-contained MSI database + embedded CAB committed."
} finally {
    if ($db) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($db) | Out-Null }
    if ($wi) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wi) | Out-Null }
    [System.GC]::Collect()
    [System.GC]::WaitForPendingFinalizers()
    if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue }
}

$msiSize = (Get-Item $OutputPath).Length
Write-Host "  [+] Successfully generated: $OutputPath ($([math]::Round($msiSize / 1KB, 1)) KB)"
Write-Host "================================================================"
