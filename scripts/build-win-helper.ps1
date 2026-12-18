#requires -Version 3.0
<#
.SYNOPSIS
    Builds native/bin/zhiliao-win-helper.exe from native/win/*.cs.

.DESCRIPTION
    Windows only. Uses the C# compiler that ships with .NET Framework 4.x
    (csc.exe) and the framework's own UI Automation assemblies. No NuGet,
    no Visual Studio, no external PowerShell modules.

    Run from wherever you like:

        powershell.exe -ExecutionPolicy Bypass -File scripts\build-win-helper.ps1

    Pass -Clean to delete the previous helper and any failed temporary output
    before compiling.
#>
[CmdletBinding()]
param(
    [switch]$Clean
)

$ErrorActionPreference = 'Stop'

function Fail {
    param([string]$Message)
    Write-Host ("[win-helper] ERROR: " + $Message) -ForegroundColor Red
    exit 1
}

if ($env:OS -ne 'Windows_NT') {
    Fail 'scripts/build-win-helper.ps1 only builds on Windows: it needs the built-in .NET Framework csc.exe and the Windows UI Automation assemblies.'
}

$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = Split-Path -Parent $scriptDir
$sourceDir = Join-Path $root 'native\win'
$binDir = Join-Path $root 'native\bin'
$outFile = Join-Path $binDir 'zhiliao-win-helper.exe'
$tmpFile = Join-Path $binDir 'zhiliao-win-helper.build.exe'
$manifest = Join-Path $sourceDir 'app.manifest'

if (-not (Test-Path -LiteralPath $sourceDir -PathType Container)) {
    Fail ("Source directory not found: " + $sourceDir)
}
if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) {
    Fail ("Application manifest not found: " + $manifest)
}

$systemRoot = $env:SystemRoot
if (-not $systemRoot) { $systemRoot = $env:WINDIR }
if (-not $systemRoot) { Fail 'SystemRoot is not set; cannot locate the .NET Framework compiler.' }

# ---------------------------------------------------------------------------
# Locate csc.exe (Framework64 first, then the 32-bit Framework fallback)
# ---------------------------------------------------------------------------
$cscCandidates = @(
    (Join-Path $systemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $systemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$csc = $null
foreach ($candidate in $cscCandidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $csc = (Resolve-Path -LiteralPath $candidate).Path
        break
    }
}
if (-not $csc) {
    Fail ('Could not find csc.exe. Looked for: ' + ($cscCandidates -join '; ') + '. Install .NET Framework 4.8 (included with Windows 11) and re-run.')
}
$frameworkDir = Split-Path -Parent $csc

$frameworkDlls = @{}
foreach ($name in @('System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll')) {
    $candidate = Join-Path $frameworkDir $name
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        Fail ("Required .NET Framework assembly is missing from " + $frameworkDir + ": " + $name + ". Install .NET Framework 4.8 and re-run.")
    }
    $frameworkDlls[$name] = (Resolve-Path -LiteralPath $candidate).Path
}

# ---------------------------------------------------------------------------
# Locate UIAutomationClient.dll / UIAutomationTypes.dll / WindowsBase.dll
# Search the runtime framework and WPF folders first, then reference assemblies.
# ---------------------------------------------------------------------------
$searchDirs = New-Object 'System.Collections.Generic.List[string]'
function Add-SearchDirectory {
    param([string]$Path)
    if (-not $Path) { return }
    try {
        if (Test-Path -LiteralPath $Path -PathType Container) {
            $full = (Resolve-Path -LiteralPath $Path).Path
            if (-not $searchDirs.Contains($full)) { [void]$searchDirs.Add($full) }
        }
    }
    catch {
        # Non-fatal: a missing candidate directory is expected on some machines.
    }
}

Add-SearchDirectory $frameworkDir
Add-SearchDirectory (Join-Path $frameworkDir 'WPF')
$framework32 = Join-Path $systemRoot 'Microsoft.NET\Framework\v4.0.30319'
$framework64 = Join-Path $systemRoot 'Microsoft.NET\Framework64\v4.0.30319'
Add-SearchDirectory $framework32
Add-SearchDirectory (Join-Path $framework32 'WPF')
Add-SearchDirectory $framework64
Add-SearchDirectory (Join-Path $framework64 'WPF')

$referenceRoots = New-Object 'System.Collections.Generic.List[string]'
$candidateRoots = @()
$programFilesX86 = ${env:ProgramFiles(x86)}
if ($programFilesX86) {
    $candidateRoots += (Join-Path $programFilesX86 'Reference Assemblies\Microsoft\Framework\.NETFramework')
}
if ($env:ProgramFiles) {
    $candidateRoots += (Join-Path $env:ProgramFiles 'Reference Assemblies\Microsoft\Framework\.NETFramework')
}
foreach ($candidateRoot in $candidateRoots) {
    if (Test-Path -LiteralPath $candidateRoot -PathType Container) {
        $full = (Resolve-Path -LiteralPath $candidateRoot).Path
        if (-not $referenceRoots.Contains($full)) { [void]$referenceRoots.Add($full) }
    }
}
foreach ($referenceRoot in $referenceRoots) {
    $versions = @()
    try {
        $versions = @(Get-ChildItem -LiteralPath $referenceRoot -Directory -ErrorAction Stop | Sort-Object -Property Name -Descending)
    }
    catch {
        $versions = @()
    }
    foreach ($version in $versions) {
        Add-SearchDirectory $version.FullName
        Add-SearchDirectory (Join-Path $version.FullName 'WPF')
    }
}

function Find-AssemblyFile {
    param([string]$FileName)
    foreach ($directory in $searchDirs) {
        $candidate = Join-Path $directory $FileName
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    foreach ($referenceRoot in $referenceRoots) {
        try {
            $found = @(Get-ChildItem -LiteralPath $referenceRoot -Recurse -Filter $FileName -File -ErrorAction SilentlyContinue | Sort-Object -Property FullName | Select-Object -First 1)
            if ($found.Count -gt 0) { return $found[0].FullName }
        }
        catch {
        }
    }
    return $null
}

$uiautomationClient = Find-AssemblyFile 'UIAutomationClient.dll'
$uiautomationTypes = Find-AssemblyFile 'UIAutomationTypes.dll'
$windowsBase = Find-AssemblyFile 'WindowsBase.dll'
if (-not $uiautomationClient -or -not $uiautomationTypes -or -not $windowsBase) {
    $missing = @()
    if (-not $uiautomationClient) { $missing += 'UIAutomationClient.dll' }
    if (-not $uiautomationTypes) { $missing += 'UIAutomationTypes.dll' }
    if (-not $windowsBase) { $missing += 'WindowsBase.dll' }
    Fail ('Could not find ' + ($missing -join ', ') + '. Searched framework/WPF and reference-assembly folders: ' + ($searchDirs -join '; ') + '. Install the .NET Framework 4.8 targeting pack (or use a Windows installation that includes the WPF/UIAutomation assemblies) and re-run.')
}

# ---------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------
$sources = @()
try {
    $sources = @(Get-ChildItem -LiteralPath $sourceDir -Filter '*.cs' -File | Sort-Object -Property Name)
}
catch {
    $sources = @()
}
if ($sources.Count -eq 0) {
    Fail ("No C# sources found in " + $sourceDir)
}

if (-not (Test-Path -LiteralPath $binDir -PathType Container)) {
    try {
        [void](New-Item -ItemType Directory -Path $binDir -Force -ErrorAction Stop)
    }
    catch {
        Fail ("Could not create output directory " + $binDir + ": " + $_.Exception.Message)
    }
}

if ($Clean) {
    if (Test-Path -LiteralPath $outFile -PathType Leaf) {
        Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $tmpFile -PathType Leaf) {
        Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
    }
}
if (Test-Path -LiteralPath $tmpFile -PathType Leaf) {
    Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------------------
# Compile. Every argument is passed separately through the call operator, so
# repositories whose absolute path contains spaces or parentheses still work.
# ---------------------------------------------------------------------------
$compilerArgs = New-Object 'System.Collections.Generic.List[string]'
[void]$compilerArgs.Add('/nologo')
[void]$compilerArgs.Add('/target:exe')
[void]$compilerArgs.Add('/platform:anycpu')
[void]$compilerArgs.Add('/optimize+')
[void]$compilerArgs.Add('/win32manifest:' + $manifest)
[void]$compilerArgs.Add('/out:' + $tmpFile)
[void]$compilerArgs.Add('/reference:' + $frameworkDlls['System.dll'])
[void]$compilerArgs.Add('/reference:' + $frameworkDlls['System.Core.dll'])
[void]$compilerArgs.Add('/reference:' + $frameworkDlls['System.Drawing.dll'])
[void]$compilerArgs.Add('/reference:' + $frameworkDlls['System.Web.Extensions.dll'])
[void]$compilerArgs.Add('/reference:' + $uiautomationClient)
[void]$compilerArgs.Add('/reference:' + $uiautomationTypes)
[void]$compilerArgs.Add('/reference:' + $windowsBase)
foreach ($source in $sources) {
    [void]$compilerArgs.Add($source.FullName)
}

Write-Host ("[win-helper] csc: " + $csc)
Write-Host ("[win-helper] UIAutomationClient: " + $uiautomationClient)
Write-Host ("[win-helper] Compiling " + $sources.Count + " source file(s) ...")

$compilerArgsArray = $compilerArgs.ToArray()
& $csc @compilerArgsArray
$compileExit = $LASTEXITCODE
if ($compileExit -ne 0) {
    if (Test-Path -LiteralPath $tmpFile -PathType Leaf) {
        Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
    }
    Fail ("csc.exe failed with exit code " + $compileExit + ". Fix the compiler errors above and re-run.")
}
if (-not (Test-Path -LiteralPath $tmpFile -PathType Leaf)) {
    Fail ("csc.exe reported success but did not produce " + $tmpFile)
}

try {
    Move-Item -LiteralPath $tmpFile -Destination $outFile -Force -ErrorAction Stop
}
catch {
    Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
    Fail ("Could not replace " + $outFile + ". Is the helper or the Electron app still running? Close it and re-run. " + $_.Exception.Message)
}

$size = (Get-Item -LiteralPath $outFile).Length
Write-Host ("[win-helper] Built " + $outFile + " (" + $size + " bytes)")
exit 0
