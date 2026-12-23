<#
.SYNOPSIS
    One-click rebuild, verify, bundle, and optional flash script for the
    FNIRSI DSO-510 dual-boot firmware (jRossel0310 OpenOSC UI + APRE-510).

.EXAMPLE
    .\build_dualboot.ps1                     # Build scope fw + bundle dual-boot .bin
    .\build_dualboot.ps1 -Sim -Tests         # Also run host unit tests & render simulator PNGs
    .\build_dualboot.ps1 -RebuildApre        # Also rebuild APRE-510 with PlatformIO
    .\build_dualboot.ps1 -Flash              # Wait for OK+Power DSO-510 drive & copy .bin
#>
param(
    [switch]$Sim,
    [switch]$Tests,
    [switch]$RebuildApre,
    [switch]$Flash,
    [string]$OutBin = "APP_DSO-510_dualboot_openosc.bin"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$FwRepo = Join-Path $Root "FNIRSIDSO510-Firmware"
$ApreRepo = Join-Path $Root "apre-510"
$Bundler = Join-Path $Root "bundle_dualboot.py"

# Ensure newly installed winget/pip toolchains are on PATH even in an older shell.
$env:PATH = [Environment]::GetEnvironmentVariable("PATH", "Machine") `
    + ";" + [Environment]::GetEnvironmentVariable("PATH", "User")

# Make POSIX utilities (rm, mkdir, sh) and user pip scripts (pio) available.
$PyScripts = "$env:APPDATA\Python\Python314\Scripts"
if (Test-Path $PyScripts) { $env:PATH = "$PyScripts;$env:PATH" }
$GitUsrBin = "C:\Program Files\Git\usr\bin"
if (Test-Path $GitUsrBin) { $env:PATH = "$GitUsrBin;$env:PATH" }
$GitSh = "C:\Program Files\Git\bin\sh.exe"
$MakeArgs = @()
if (Test-Path $GitSh) { $MakeArgs += "SHELL=$GitSh" }

# Also add known ARM GCC / WinLibs install dirs if PATH wasn't updated yet.
$ArmBinRoots = @("C:\Program Files\Arm", "C:\Program Files (x86)\Arm GNU Toolchain arm-none-eabi")
foreach ($r in $ArmBinRoots) {
    if (Test-Path $r) {
        Get-ChildItem $r -Recurse -Depth 4 -Filter "arm-none-eabi-gcc.exe" -ErrorAction SilentlyContinue | ForEach-Object {
            if ($env:PATH -notlike "*$($_.DirectoryName)*") { $env:PATH = "$($_.DirectoryName);$env:PATH" }
        }
    }
}
Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    Get-ChildItem $_.FullName -Recurse -Depth 3 -Filter "gcc.exe" -ErrorAction SilentlyContinue | ForEach-Object {
        $dir = $_.DirectoryName
        if ($env:PATH -notlike "*$dir*") { $env:PATH = "$dir;$env:PATH" }
    }
    Get-ChildItem $_.FullName -Recurse -Depth 3 -Filter "make.exe" -ErrorAction SilentlyContinue | ForEach-Object {
        $dir = $_.DirectoryName
        if ($env:PATH -notlike "*$dir*") { $env:PATH = "$dir;$env:PATH" }
    }
}

foreach ($tool in @("make", "arm-none-eabi-gcc", "python")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Required tool '$tool' not found on PATH."
    }
}

# Sync workspace openosc_ui/ into firmware repo if present.
$UiSrc = Join-Path $Root "openosc_ui"
if (Test-Path (Join-Path $UiSrc "ui.c")) {
    Copy-Item (Join-Path $UiSrc "ui.h") (Join-Path $FwRepo "fw\app\ui.h") -Force
    Copy-Item (Join-Path $UiSrc "ui.c") (Join-Path $FwRepo "fw\app\ui.c") -Force
}

if ($Tests) {
    Write-Host "==> Running host unit tests..." -ForegroundColor Cyan
    & make @MakeArgs CC=gcc -C (Join-Path $FwRepo "tests")
    if ($LASTEXITCODE -ne 0) { throw "Host unit tests failed." }
}

if ($Sim) {
    Write-Host "==> Building & running UI simulator..." -ForegroundColor Cyan
    & make @MakeArgs CC=gcc -C (Join-Path $FwRepo "sim") ppm
    if ($LASTEXITCODE -ne 0) { throw "UI simulator build/run failed." }
    $SimDir = Join-Path $FwRepo "sim"
    $OutDir = Join-Path $FwRepo "docs\screens"
    python -c "import glob, os; from PIL import Image; out=r'$OutDir'; os.makedirs(out, exist_ok=True); [Image.open(f).save(os.path.join(out, os.path.basename(f)[:-4]+'.png'), optimize=True) or print('->', os.path.basename(f)[:-4]+'.png') for f in sorted(glob.glob(r'$SimDir\build\ppm\*.ppm'))]"
    if ($LASTEXITCODE -ne 0) { throw "Simulator PNG export failed." }
}

Write-Host "==> Building primary scope firmware (fw/build/APP_DSO-510_app.bin)..." -ForegroundColor Cyan
& make @MakeArgs -C (Join-Path $FwRepo "fw")
if ($LASTEXITCODE -ne 0) { throw "Firmware build failed." }

$PrimaryBin = Join-Path $FwRepo "fw\build\APP_DSO-510_app.bin"
if ($RebuildApre) {
    Write-Host "==> Rebuilding APRE-510 with PlatformIO..." -ForegroundColor Cyan
    Push-Location $ApreRepo
    try {
        & pio run
        if ($LASTEXITCODE -ne 0) { throw "APRE-510 PlatformIO build failed." }
    } finally {
        Pop-Location
    }
    $ApreBin = Join-Path $ApreRepo ".pio\build\flash_apre\firmware.bin"
} else {
    $ApreBin = Join-Path $ApreRepo "bin\APRE-510_v0.49.bin"
}

$FinalBin = Join-Path $Root $OutBin
Write-Host "==> Bundling dual-boot image -> $FinalBin" -ForegroundColor Cyan
python $Bundler $PrimaryBin $ApreBin --vector-hook --out $FinalBin
if ($LASTEXITCODE -ne 0) { throw "Dual-boot bundling failed." }

if ($Flash) {
    Write-Host "==> Waiting for DSO-510 IAP drive (hold OK + press Power)..." -ForegroundColor Yellow
    $Drive = $null
    while (-not $Drive) {
        $Drive = Get-Volume | Where-Object {
            $_.DriveLetter -and $_.FileSystemLabel -eq "DSO-510" -and (Test-Path "$($_.DriveLetter):\Ready.TXT")
        } | Select-Object -First 1
        if (-not $Drive) { Start-Sleep -Milliseconds 500 }
    }
    $Dest = "$($Drive.DriveLetter):\$(Split-Path -Leaf $FinalBin)"
    Write-Host "==> Copying $FinalBin -> $Dest" -ForegroundColor Green
    Copy-Item $FinalBin $Dest -Force
    Write-Host "==> Done! Scope should flash and reboot automatically." -ForegroundColor Green
}
