param(
    [string]$ExtensionId,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$HostName = "com.occi.clipboard_helper"
$InstallDir = [System.IO.Path]::GetFullPath("$env:LOCALAPPDATA\occi")
$HostExe = "$InstallDir\clipboard_helper.exe"
$Launcher = "$InstallDir\clipboard_helper.bat"
$RemoteBase = "https://raw.githubusercontent.com/Gabe-LS/One-Click-Copy-Image/main/native-host/windows"
$ScriptDir = if ($MyInvocation.MyCommand.Path) { Split-Path -Parent $MyInvocation.MyCommand.Path } else { "" }

$BrowserRegPaths = @{
    "Chrome"   = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
    "Brave"    = "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
    "Edge"     = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
    "Vivaldi"  = "HKCU:\Software\Vivaldi\NativeMessagingHosts\$HostName"
    "Chromium" = "HKCU:\Software\Chromium\NativeMessagingHosts\$HostName"
}

$BrowserManifestDirs = @{
    "Chrome" = "$env:LOCALAPPDATA\Google\Chrome\User Data\NativeMessagingHosts"
    "Brave"  = "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data\NativeMessagingHosts"
    "Edge"   = "$env:LOCALAPPDATA\Microsoft\Edge\User Data\NativeMessagingHosts"
}

# --- Safety: validate paths and content before any write/delete ---

function Assert-ValidInstallDir {
    if (-not $env:LOCALAPPDATA -or $env:LOCALAPPDATA -eq "\") {
        Write-Host "FATAL: %LOCALAPPDATA% is empty or invalid. Cannot proceed safely."
        exit 1
    }
    if (-not $InstallDir -or $InstallDir -eq "\" -or $InstallDir -eq $env:LOCALAPPDATA) {
        Write-Host "FATAL: Install directory path is invalid: '$InstallDir'"
        exit 1
    }
    $expected = [System.IO.Path]::GetFullPath("$env:LOCALAPPDATA\occi")
    if ($InstallDir -ne $expected) {
        Write-Host "FATAL: Install directory is not the expected path: '$InstallDir'"
        exit 1
    }
    $item = Get-Item $InstallDir -ErrorAction SilentlyContinue
    if ($item -and $item.LinkType) {
        Write-Host "FATAL: '$InstallDir' is a symbolic link or junction. Refusing to proceed."
        Write-Host "If you did not create this link, remove it and try again."
        exit 1
    }
}

function Assert-ValidManifestPath($path) {
    $normalized = [System.IO.Path]::GetFullPath($path)
    $expectedBase = [System.IO.Path]::GetFullPath($env:LOCALAPPDATA)
    if (-not $normalized.StartsWith($expectedBase, [System.StringComparison]::OrdinalIgnoreCase) -or
        $normalized -notmatch "$([regex]::Escape($HostName))\.json$") {
        Write-Host "FATAL: Manifest path is outside expected location: '$path'"
        exit 1
    }
}

function Assert-ValidRegPath($regPath) {
    if ($regPath -notmatch "^HKCU:\\Software\\" -or $regPath -notmatch [regex]::Escape($HostName)) {
        Write-Host "FATAL: Registry path is outside expected location: '$regPath'"
        exit 1
    }
}

function Test-OurManifest($path) {
    if (Test-Path $path) {
        $content = Get-Content $path -Raw -ErrorAction SilentlyContinue
        if ($content -and $content -match $HostName) { return $true }
        Write-Host "  WARNING: '$path' does not belong to us. Skipping."
        return $false
    }
    return $false
}

function Test-OurInstallDir {
    if (-not (Test-Path $InstallDir)) { return $false }
    # Must contain at least one of our known files
    if ((Test-Path "$InstallDir\clipboard_helper.exe") -or
        (Test-Path "$InstallDir\clipboard_helper.bat") -or
        (Test-Path "$InstallDir\$HostName.json")) {
        return $true
    }
    Write-Host "  WARNING: '$InstallDir' does not contain expected helper files. Skipping removal."
    return $false
}

function Test-OurRegKey($regPath) {
    if (-not (Test-Path $regPath)) { return $false }
    $val = (Get-ItemProperty $regPath -ErrorAction SilentlyContinue).'(default)'
    if ($val -and $val -match $HostName) { return $true }
    Write-Host "  WARNING: Registry key '$regPath' does not point to our manifest. Skipping."
    return $false
}

function Confirm-Action($prompt) {
    $answer = Read-Host "$prompt [y/N]"
    return $answer -match '^[yY]$'
}

# Also reads what each browser has registered: an install that left no copy in
# $InstallDir would otherwise lose IDs that currently work.
function Get-ExistingIds {
    $manifestFiles = @("$InstallDir\$HostName.json")
    foreach ($regPath in $BrowserRegPaths.Values) {
        $registered = (Get-ItemProperty $regPath -ErrorAction SilentlyContinue).'(default)'
        if ($registered) { $manifestFiles += $registered }
    }
    foreach ($dir in $BrowserManifestDirs.Values) {
        $manifestFiles += "$dir\$HostName.json"
    }

    $ids = @()
    foreach ($file in ($manifestFiles | Select-Object -Unique)) {
        $content = Get-Content $file -Raw -ErrorAction SilentlyContinue
        if ($content) {
            $ids += [regex]::Matches($content, 'chrome-extension://([a-z]{32})/') | ForEach-Object { $_.Groups[1].Value }
        }
    }
    return @($ids | Select-Object -Unique)
}

function Do-Uninstall {
    Assert-ValidInstallDir

    Write-Host ""
    Write-Host "One-Click Copy Image - Uninstall GIF Helper"
    Write-Host "--------------------------------------------"
    Write-Host ""
    Write-Host "This will remove the GIF clipboard helper from your PC."
    Write-Host ""
    Write-Host "What will be removed:"

    $found = $false

    foreach ($browser in $BrowserRegPaths.Keys) {
        $regPath = $BrowserRegPaths[$browser]
        if (Test-Path $regPath) {
            Write-Host "  - Registry: $regPath"
            $found = $true
        }
    }

    foreach ($browser in $BrowserManifestDirs.Keys) {
        $f = "$($BrowserManifestDirs[$browser])\$HostName.json"
        if (Test-Path $f) {
            Write-Host "  - File: $f"
            $found = $true
        }
    }

    if (Test-Path $InstallDir) {
        Write-Host "  - Directory: $InstallDir\ (entire directory)"
        $found = $true
    }

    if (-not $found) {
        Write-Host ""
        Write-Host "Nothing to remove - the helper is not installed."
        return
    }

    Write-Host ""
    Write-Host "The extension itself will not be affected. You can reinstall"
    Write-Host "the helper at any time by running this script again."
    Write-Host ""

    if (-not (Confirm-Action "Remove the helper?")) {
        Write-Host "Cancelled - nothing was changed."
        return
    }

    Write-Host ""

    foreach ($browser in $BrowserRegPaths.Keys) {
        $regPath = $BrowserRegPaths[$browser]
        Assert-ValidRegPath $regPath
        if (Test-OurRegKey $regPath) {
            Remove-Item $regPath -Force
            Write-Host "  Removed registry: $regPath"
        }
    }

    foreach ($browser in $BrowserManifestDirs.Keys) {
        $f = "$($BrowserManifestDirs[$browser])\$HostName.json"
        Assert-ValidManifestPath $f
        if (Test-OurManifest $f) {
            Remove-Item $f -Force
            Write-Host "  Removed file: $f"
        }
    }

    if (Test-OurInstallDir) {
        Remove-Item $InstallDir -Recurse -Force
        Write-Host "  Removed directory: $InstallDir"
    }

    Write-Host ""
    Write-Host "All done! Restart your browser to finish."
}

function Do-Install {
    param([string]$Id)

    Assert-ValidInstallDir

    Write-Host ""
    Write-Host "One-Click Copy Image - GIF Helper Setup"
    Write-Host "----------------------------------------"
    Write-Host ""
    Write-Host "Welcome! This installs a small helper that lets the extension"
    Write-Host "copy animated GIFs to your clipboard. Without it, GIFs are"
    Write-Host "saved to your Downloads folder instead."
    Write-Host ""
    Write-Host "The helper:"
    Write-Host "  - Runs only when you click Copy on a GIF"
    Write-Host "  - Compiled from source during install (no third-party downloads)"
    Write-Host "  - Stays in your user folder (no admin needed)"
    Write-Host "  - Is easy to remove (see instructions at the end)"
    Write-Host ""

    if (-not $Id) {
        Write-Host "To find your extension ID:"
        Write-Host "  1. Open chrome://extensions (or brave://extensions)"
        Write-Host "  2. Find 'One-Click Copy Image'"
        Write-Host "  3. Copy the ID (32 lowercase letters)"
        Write-Host ""
        $Id = Read-Host "Extension ID"
    }

    if ($Id -notmatch '^[a-z]{32}$') {
        Write-Host ""
        Write-Host "That doesn't look like a valid extension ID."
        Write-Host "It should be exactly 32 lowercase letters, like: linegepjibpagogcacmjfcpclppgjgmm"
        exit 1
    }

    $allIds = @($Id)
    $existingIds = @(Get-ExistingIds)
    foreach ($existing in $existingIds) {
        if ($existing -and $existing -ne $Id) {
            $allIds += $existing
        }
    }

    $detectedBrowsers = @()
    $BrowserBaseKeys = @{
        "Chrome"   = "HKCU:\Software\Google\Chrome"
        "Brave"    = "HKCU:\Software\BraveSoftware\Brave-Browser"
        "Edge"     = "HKCU:\Software\Microsoft\Edge"
        "Vivaldi"  = "HKCU:\Software\Vivaldi"
        "Chromium" = "HKCU:\Software\Chromium"
    }
    foreach ($browser in $BrowserBaseKeys.Keys) {
        if (Test-Path $BrowserBaseKeys[$browser]) {
            $detectedBrowsers += $browser
        }
    }
    if ($detectedBrowsers.Count -eq 0) { $detectedBrowsers = @("Chrome") }

    Write-Host ""
    Write-Host "Ready to install. Here's what will happen:"
    Write-Host ""
    Write-Host "  1. Compile and install helper to: $InstallDir\"
    Write-Host "  2. Register with: $($detectedBrowsers -join ', ')"
    Write-Host "     (registry under HKCU:\Software\<browser>\NativeMessagingHosts\)"
    if ($allIds.Count -gt 1) {
        Write-Host "  3. Allowed extension IDs:"
        foreach ($id in $allIds) {
            Write-Host "     - $id"
        }
    }
    Write-Host ""
    Write-Host "  Only these locations will be modified. Nothing else on your system is touched."
    Write-Host ""

    if (-not (Confirm-Action "Continue?")) {
        Write-Host "Cancelled - nothing was changed."
        return
    }

    Write-Host ""

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

    $csFile = "clipboard_helper.cs"
    $localFile = if ($ScriptDir) { "$ScriptDir\$csFile" } else { "" }
    $tmpCs = "$InstallDir\$csFile"
    if ($localFile -and (Test-Path $localFile)) {
        Copy-Item $localFile $tmpCs -Force
    } else {
        Write-Host "  Downloading source..."
        try {
            Invoke-WebRequest -Uri "$RemoteBase/$csFile" -OutFile $tmpCs -UseBasicParsing
        } catch {
            Write-Host ""
            Write-Host "Download failed. Check your internet connection and try again."
            exit 1
        }
    }

    # Verify downloaded file is valid C# source
    $firstLine = Get-Content $tmpCs -TotalCount 1
    if ($firstLine -notmatch "^using ") {
        Write-Host "  ERROR: Downloaded file is not valid C# source. Aborting."
        Remove-Item $tmpCs -Force -ErrorAction SilentlyContinue
        exit 1
    }

    # Kill any running instance before overwriting
    $runningProcs = Get-Process -Name "clipboard_helper" -ErrorAction SilentlyContinue
    if ($runningProcs) {
        Write-Host "  Stopping running helper process..."
        $runningProcs | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 500
    }

    Write-Host "  Compiling helper..."
    $csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    if (-not (Test-Path $csc)) {
        $csc = "$env:SystemRoot\Microsoft.NET\Framework\v4.0.30319\csc.exe"
    }
    if (-not (Test-Path $csc)) {
        Write-Host "  ERROR: C# compiler not found. .NET Framework 4.x is required."
        exit 1
    }
    $cscOut = "$InstallDir\compile_out.log"
    $cscErr = "$InstallDir\compile_err.log"
    $cscArgs = "/nologo /out:`"$HostExe`" /r:System.Windows.Forms.dll /r:System.Drawing.dll `"$tmpCs`""
    $compile = Start-Process $csc -ArgumentList $cscArgs -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput $cscOut -RedirectStandardError $cscErr
    if ($compile.ExitCode -ne 0) {
        Write-Host "  Compilation failed:"
        if (Test-Path $cscErr) { Get-Content $cscErr | ForEach-Object { Write-Host "    $_" } }
        if (Test-Path $cscOut) { Get-Content $cscOut | ForEach-Object { Write-Host "    $_" } }
        exit 1
    }
    Remove-Item $cscOut, $cscErr -Force -ErrorAction SilentlyContinue
    Remove-Item $tmpCs -Force -ErrorAction SilentlyContinue
    Remove-Item "$InstallDir\clipboard_copy.exe" -Force -ErrorAction SilentlyContinue
    Write-Host "  Helper compiled"

    Set-Content $Launcher "@echo off`n`"$HostExe`"" -Encoding ASCII
    Write-Host "  Helper installed"

    $origins = @($allIds | ForEach-Object { "chrome-extension://$_/" })

    $manifest = @{
        name = $HostName
        description = "Clipboard helper for One-Click Copy Image"
        path = $Launcher
        type = "stdio"
        allowed_origins = $origins
    } | ConvertTo-Json

    $manifestFile = "$InstallDir\$HostName.json"
    Set-Content $manifestFile $manifest -Encoding UTF8

    $installed = 0
    foreach ($browser in $detectedBrowsers) {
        $regPath = $BrowserRegPaths[$browser]
        if (-not $regPath) { continue }
        Assert-ValidRegPath $regPath
        New-Item -Path $regPath -Force | Out-Null
        Set-ItemProperty -Path $regPath -Name "(Default)" -Value $manifestFile
        Write-Host "  Registered for $browser"
        $installed++
    }

    foreach ($browser in $BrowserManifestDirs.Keys) {
        $dir = $BrowserManifestDirs[$browser]
        if (Test-Path (Split-Path $dir)) {
            $manifestPath = "$dir\$HostName.json"
            Assert-ValidManifestPath $manifestPath
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
            Set-Content $manifestPath $manifest -Encoding UTF8
        }
    }

    if ($installed -eq 0) {
        $regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
        Assert-ValidRegPath $regPath
        New-Item -Path $regPath -Force | Out-Null
        Set-ItemProperty -Path $regPath -Name "(Default)" -Value $manifestFile
        Write-Host "  Registered for Chrome"
    }

    Write-Host ""
    Write-Host "All done! Restart your browser, and GIF copying will work."
    Write-Host ""
    Write-Host "To remove the helper, run:"
    Write-Host "  irm https://raw.githubusercontent.com/Gabe-LS/One-Click-Copy-Image/main/native-host/windows/install.ps1 -OutFile `$env:TEMP\occi-install.ps1; powershell -ExecutionPolicy Bypass -File `$env:TEMP\occi-install.ps1 -Uninstall; Remove-Item `$env:TEMP\occi-install.ps1"
}

if ($Uninstall) {
    Do-Uninstall
} else {
    Do-Install -Id $ExtensionId
}
