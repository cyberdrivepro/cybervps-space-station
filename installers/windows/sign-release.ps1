<#
.SYNOPSIS
    CyberVPS Phase 14 Production Authenticode Signing & Verification Pipeline.
.DESCRIPTION
    Signs Windows executables (.exe), Windows Installer packages (.msi), and PowerShell
    installers (.ps1) using SHA-256 + RFC 3161 timestamping via Windows SDK signtool.exe
    or PowerShell Set-AuthenticodeSignature.
    Never modifies or disables Windows Defender or creates exclusions.
#>

param(
    [string]$DistDir = (Join-Path $PSScriptRoot "..\..\dist\windows"),
    [string]$PfxPath = $env:CYBERVPS_CODESIGN_PFX,
    [string]$PfxPassword = $env:CYBERVPS_CODESIGN_PASSWORD,
    [string]$Thumbprint = $env:CYBERVPS_CODESIGN_THUMBPRINT,
    [string]$TimestampUrl = "http://timestamp.digicert.com",
    [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'

function Find-SignTool {
    $cmd = Get-Command "signtool.exe" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $kitsRoot = "C:\Program Files (x86)\Windows Kits"
    if (Test-Path $kitsRoot) {
        $found = Get-ChildItem -Path $kitsRoot -Recurse -Filter "signtool.exe" -ErrorAction SilentlyContinue |
                 Where-Object { $_.FullName -match "\\x64\\signtool\.exe$" } |
                 Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    return $null
}

$targets = @()
if (Test-Path $DistDir) {
    $targets += Get-ChildItem -Path $DistDir -File | Where-Object { $_.Extension -in ".exe", ".msi" }
}
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$psInstallers = @(
    (Join-Path $repoRoot "install.ps1"),
    (Join-Path $repoRoot "scripts\install-agent.ps1")
) | Where-Object { Test-Path $_ } | ForEach-Object { Get-Item $_ }
$targets += $psInstallers

$signTool = Find-SignTool
$hasCert = (($PfxPath -and (Test-Path $PfxPath)) -or $Thumbprint)

if ($hasCert) {
    Write-Host "[*] Authenticode Signing Pipeline active (Timestamp: $TimestampUrl)..."
    foreach ($art in $targets) {
        if ($art.Extension -eq ".ps1") {
            $cert = if ($PfxPath -and (Test-Path $PfxPath)) {
                $secPwd = if ($PfxPassword) { ConvertTo-SecureString $PfxPassword -AsPlainText -Force } else { $null }
                New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($PfxPath, $secPwd)
            } else {
                Get-ChildItem -Path Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue |
                    Where-Object { $_.Thumbprint -eq $Thumbprint } | Select-Object -First 1
            }
            if (-not $cert) { throw "Signing certificate not found for PS1 signing." }
            $resSig = Set-AuthenticodeSignature -FilePath $art.FullName -Certificate $cert -HashAlgorithm SHA256 -TimestampServer $TimestampUrl
            if ($resSig.Status -ne "Valid") { throw "PS1 signing verification failed for $($art.Name): $($resSig.StatusMessage)" }
        } else {
            if (-not $signTool) { throw "Windows SDK signtool.exe is required to sign $($art.Name)." }
            $stArgs = @("sign", "/fd", "SHA256", "/tr", $TimestampUrl, "/td", "SHA256")
            if ($PfxPath -and (Test-Path $PfxPath)) {
                $stArgs += @("/f", $PfxPath)
                if ($PfxPassword) { $stArgs += @("/p", $PfxPassword) }
            } elseif ($Thumbprint) {
                $stArgs += @("/sha1", $Thumbprint)
            }
            $stArgs += $art.FullName
            & $signTool @stArgs
            if ($LASTEXITCODE -ne 0) { throw "signtool sign failed for $($art.Name)" }
            & $signTool verify /pa /v $art.FullName
            if ($LASTEXITCODE -ne 0) { throw "signtool verify failed for $($art.Name)" }
        }
        Write-Host "  [+] Signed & verified: $($art.Name)"
    }
} elseif ($RequireSigned) {
    throw "RELEASE GATE FAILED: -RequireSigned specified but no CYBERVPS_CODESIGN_PFX or CYBERVPS_CODESIGN_THUMBPRINT signing credential is configured."
} else {
    Write-Warning "No signing certificate configured (CYBERVPS_CODESIGN_PFX / CYBERVPS_CODESIGN_THUMBPRINT). Artifacts remain NotSigned (expected for local/dev builds; release builds must pass -RequireSigned)."
}

Write-Host "`n[*] Authenticode Diagnostic Audit:"
$results = @()
foreach ($art in $targets) {
    $sig = Get-AuthenticodeSignature -LiteralPath $art.FullName
    $hash = (Get-FileHash -LiteralPath $art.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $rec = [PSCustomObject]@{
        file = $art.Name
        size_bytes = $art.Length
        sha256 = $hash
        signature_status = $sig.Status.ToString()
        publisher = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "NotSigned" }
        timestamper = if ($sig.TimeStamperCertificate) { $sig.TimeStamperCertificate.Subject } else { "None" }
    }
    $results += $rec
    if ($RequireSigned -and $sig.Status.ToString() -ne "Valid") {
        throw "RELEASE GATE FAILED: Artifact $($art.Name) signature status is '$($sig.Status)' (must be Valid)."
    }
}
$results | Format-Table -AutoSize
