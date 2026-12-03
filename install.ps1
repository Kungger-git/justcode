$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = if ($args.Count -ge 1) { $args[0] } else { Join-Path $env:LOCALAPPDATA "justcode\bin" }

New-Item -ItemType Directory -Force -Path $target | Out-Null

if (Get-Command cargo -ErrorAction SilentlyContinue) {
    Write-Host "Building the justcode TUI (release)..."
    cargo build --release --manifest-path (Join-Path $root "tui\Cargo.toml")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Warning "cargo was not found. The TUI will not be available until it is built."
    Write-Warning "You can still run the terminal CLI with: justcode --cli"
}

$built = Join-Path $root "target\release\justcode-tui.exe"
if (Test-Path $built) {
    Copy-Item -Force $built (Join-Path $target "justcode-tui.exe")
}

$launcher = Join-Path $target "justcode.cmd"
$script = Join-Path $root "bin\justcode.js"
@"
@echo off
node "$script" %*
"@ | Set-Content -Path $launcher -Encoding ASCII

Write-Host "Installed justcode to $target"
$entries = $env:PATH -split ';'
if ($entries -notcontains $target) {
    Write-Host "Note: add $target to your PATH to run justcode from anywhere."
}
