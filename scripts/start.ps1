# Start the Multi-Agent Command Center local console.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\start.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not $env:MCC_PORT) { $env:MCC_PORT = '47321' }
node src\server.js
