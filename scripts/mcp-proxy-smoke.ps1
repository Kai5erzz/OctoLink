# MCP Proxy Smoke Test - exercises the stdio proxy binary against a running
# OctoLink GUI MCP server.  Tests: initialize handshake, notifications/initialized,
# and tools/list.
#
# Prerequisites:
#   - OctoLink GUI running with MCP server started
#   - octolink-mcp-proxy binary built (cargo build --bin octolink-mcp-proxy)
#
# Usage: pwsh scripts/mcp-proxy-smoke.ps1 [-Port 48731] [-McpHost 127.0.0.1] [-ProxyPath <path>] [-Build]

param(
    [int]$Port = 48731,
    [string]$McpHost = "127.0.0.1",
    [string]$ProxyPath = "",
    [switch]$Build
)

$ErrorActionPreference = "Stop"

# Optionally build the proxy binary first.
if ($Build) {
    Write-Host "Building octolink-mcp-proxy..." -ForegroundColor Cyan
    Push-Location "src-tauri"
    try {
        cargo build --bin octolink-mcp-proxy
        if ($LASTEXITCODE -ne 0) {
            Write-Host "ERROR: cargo build failed (exit code $LASTEXITCODE)" -ForegroundColor Red
            exit 1
        }
    } finally {
        Pop-Location
    }
    Write-Host ""
}

# Resolve proxy binary path.
if (-not $ProxyPath) {
    $ProxyPath = "src-tauri/target/debug/octolink-mcp-proxy.exe"
    if (-not (Test-Path $ProxyPath)) {
        Write-Host "ERROR: Proxy binary not found at $ProxyPath" -ForegroundColor Red
        Write-Host "Build it first: cd src-tauri && cargo build --bin octolink-mcp-proxy" -ForegroundColor Yellow
        exit 1
    }
}

Write-Host "=== MCP Proxy Smoke Test ==="
Write-Host "Proxy: $ProxyPath"
Write-Host "Host:  $McpHost"
Write-Host "Port:  $Port"
Write-Host ""

# Build the JSON-RPC messages.
$init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"proxy-smoke","version":"0.1.0"}}}'
$notif = '{"jsonrpc":"2.0","method":"notifications/initialized"}'
$toolsList = '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $ProxyPath
$psi.Arguments = "--host $McpHost --port $Port"
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true

$proc = [System.Diagnostics.Process]::Start($psi)
$stdoutTask = $proc.StandardOutput.ReadToEndAsync()
$stderrTask = $proc.StandardError.ReadToEndAsync()
$proc.StandardInput.WriteLine($init)
$proc.StandardInput.WriteLine($notif)
$proc.StandardInput.WriteLine($toolsList)
$proc.StandardInput.Close()

# Wait for the proxy to finish. The proxy itself has a 30s request timeout,
# so the smoke wrapper waits a little longer to surface the real error.
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while (-not $proc.HasExited -and $sw.ElapsedMilliseconds -lt 45000) {
    Start-Sleep -Milliseconds 100
}
if (-not $proc.HasExited) {
    Write-Host "ERROR: Proxy did not exit within 45 seconds" -ForegroundColor Red
    $proc.Kill()
    exit 1
}

$output = $stdoutTask.Result
$stderr = $stderrTask.Result

# Detect connection failures - the GUI MCP server is probably not running.
if ($proc.ExitCode -eq 2 -or $stderr -match "failed to connect") {
    Write-Host ""
    Write-Host "ERROR: Could not connect to OctoLink MCP server on ${McpHost}:${Port}" -ForegroundColor Red
    Write-Host "The OctoLink GUI must be running with the MCP server started before the proxy can connect." -ForegroundColor Yellow
    Write-Host "Open the Agent Bridge modal in the OctoLink UI and click 'Start MCP Server'." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "--- stderr ---"
    Write-Host $stderr
    exit 2
}

Write-Host "--- stderr ---"
Write-Host $stderr
Write-Host "--- stdout ---"
Write-Host $output
Write-Host "--- end ---"

# Validate: we expect at least 2 JSON lines in stdout (initialize response + tools/list response).
$lines = ($output -split "`n") | Where-Object { $_.Trim() -ne "" }
if ($lines.Count -lt 2) {
    Write-Host "FAIL: Expected at least 2 response lines, got $($lines.Count)" -ForegroundColor Red
    exit 1
}

# Check that the first line is a valid initialize response.
try {
    $initResp = $lines[0] | ConvertFrom-Json
    if ($initResp.result.serverInfo.name -ne "octolink-mcp") {
        Write-Host "FAIL: Expected serverInfo.name = 'octolink-mcp', got '$($initResp.result.serverInfo.name)'" -ForegroundColor Red
        exit 1
    }
} catch {
    Write-Host "FAIL: Could not parse initialize response: $_" -ForegroundColor Red
    exit 1
}

# Check that tools/list response contains a tools array.
try {
    $toolsResp = $lines[1] | ConvertFrom-Json
    if (-not $toolsResp.result.tools) {
        Write-Host "FAIL: tools/list response missing 'tools' array" -ForegroundColor Red
        exit 1
    }
    Write-Host "Found $($toolsResp.result.tools.Count) tools"
} catch {
    Write-Host "FAIL: Could not parse tools/list response: $_" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "Smoke test PASSED." -ForegroundColor Green
exit 0
