# Runs every automated check: API tests (pytest), TypeScript typecheck, unit tests (Vitest)
# and, with -E2E, the Playwright browser tests (needs a Playwright Chromium build; see
# docs\troubleshooting.md).
param([switch]$E2E)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$api = Join-Path $root "apps\api"
$venvPy = Join-Path $api ".venv\Scripts\python.exe"
$failed = @()

function Invoke-Step($name, [scriptblock]$block) {
    Write-Host "`n=== $name ===" -ForegroundColor Cyan
    & $block
    if ($LASTEXITCODE -ne 0) { $script:failed += $name }
}

Invoke-Step "API tests (pytest)" { Push-Location $api; try { & $venvPy -m pytest -q } finally { Pop-Location } }
Push-Location $root
try {
    Invoke-Step "Typecheck" { npm run typecheck }
    Invoke-Step "Unit tests (Vitest)" { npm test }
    if ($E2E) { Invoke-Step "Browser tests (Playwright)" { npm run test:e2e } }
} finally { Pop-Location }

if ($failed.Count) { Write-Host "`nFAILED: $($failed -join ', ')" -ForegroundColor Red; exit 1 }
Write-Host "`nAll checks passed." -ForegroundColor Green
