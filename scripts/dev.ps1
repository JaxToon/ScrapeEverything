# Development: starts the local API on http://127.0.0.1:8765 and the dashboard (Vite) on
# http://127.0.0.1:5173. Ctrl+C stops both.
#   -ApiOnly    run only the API (it also serves the built dashboard at http://127.0.0.1:8765/
#               when apps\dashboard\dist exists; build it with `npm run build`)
#   -Extension  also rebuild the extension on change (esbuild watch)
param([switch]$ApiOnly, [switch]$Extension)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$api = Join-Path $root "apps\api"
$venvPy = Join-Path $api ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) { throw "Python venv missing. Run scripts\setup.ps1 first." }

if ($ApiOnly) {
    Push-Location $api
    try { & $venvPy -m app } finally { Pop-Location }
    return
}

$procs = @()
try {
    $procs += Start-Process -FilePath $venvPy -ArgumentList "-m", "app" -WorkingDirectory $api -PassThru -NoNewWindow
    if ($Extension) {
        $procs += Start-Process -FilePath "npm.cmd" -ArgumentList "run", "watch", "-w", "apps/extension" -WorkingDirectory $root -PassThru -NoNewWindow
    }
    Write-Host "API:       http://127.0.0.1:8765  (health: /api/health)"
    Write-Host "Dashboard: http://127.0.0.1:5173"
    Push-Location $root
    try { npm run dev -w apps/dashboard } finally { Pop-Location }
} finally {
    foreach ($p in $procs) {
        if ($p -and -not $p.HasExited) { & taskkill /PID $p.Id /T /F | Out-Null }
    }
}
