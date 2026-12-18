# One-time setup: Python venv + API deps, npm workspaces, and builds (dashboard + extension).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$api = Join-Path $root "apps\api"
$venvPy = Join-Path $api ".venv\Scripts\python.exe"

if (-not (Test-Path $venvPy)) {
    Write-Host "Creating Python venv (needs Python 3.11+ via the 'py' launcher or 'python')..."
    if (Get-Command py -ErrorAction SilentlyContinue) { py -3.11 -m venv (Join-Path $api ".venv") }
    else { python -m venv (Join-Path $api ".venv") }
    if ($LASTEXITCODE -ne 0) { throw "venv creation failed" }
}
& $venvPy -m pip install --upgrade pip | Out-Null
& $venvPy -m pip install -r (Join-Path $api "requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

Push-Location $root
try {
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "build failed" }
} finally { Pop-Location }

Write-Host ""
Write-Host "Setup complete."
Write-Host "  Start the app:          scripts\dev.ps1"
Write-Host "  Load the extension:     chrome://extensions -> Developer mode -> Load unpacked -> apps\extension\dist"
Write-Host "  Serve test fixtures:    scripts\serve-fixtures.ps1  (http://localhost:8000/products.html)"
