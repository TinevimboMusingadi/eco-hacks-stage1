# One-command local run (Windows PowerShell): venv + deps + .env + server + browser.
#   Right-click > Run with PowerShell, or:  powershell -ExecutionPolicy Bypass -File .\run.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) { py -3 -m venv .venv 2>$null; if (-not (Test-Path .venv)) { python -m venv .venv } }
& .\.venv\Scripts\python.exe -m pip install -q -r requirements.txt
$hasKey = (Test-Path .env) -and (Select-String -Path .env -Pattern '^CAIMEX_API_KEY=sk-' -Quiet)
if (-not $hasKey) {
  $key = Read-Host "Paste your CAIMEX API key (sk-or-...)"
  Set-Content -Path .env -Value "CAIMEX_API_KEY=$key" -Encoding ascii
  Write-Host "Saved to .env (git-ignored)."
}
$port = if ($env:PORT) { $env:PORT } else { 8000 }
Start-Job { Start-Sleep 3; Start-Process "http://localhost:$using:port" } | Out-Null
& .\.venv\Scripts\python.exe -m uvicorn app.server:app --host 127.0.0.1 --port $port
