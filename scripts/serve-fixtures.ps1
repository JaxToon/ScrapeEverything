# Serves the local test sites in tests\fixtures at http://localhost:8000 (bound to 127.0.0.1).
# Open e.g. http://localhost:8000/products.html, /directory.html, /articles.html, /table.html,
# /pagination/page-1.html. A different port from the API, so it is a separate origin.
param([int]$Port = 8000)
$root = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $root "apps\api\.venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) { $venvPy = "python" }
Write-Host "Fixtures: http://localhost:$Port/products.html   (Ctrl+C to stop)"
& $venvPy -m http.server $Port --bind 127.0.0.1 --directory (Join-Path $root "tests\fixtures")
