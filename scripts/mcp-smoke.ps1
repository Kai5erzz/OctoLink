# MCP Smoke Test — connects to the OctoLink MCP server and runs a basic handshake.
# Usage: pwsh scripts/mcp-smoke.ps1 [-Port 48731]

param(
    [int]$Port = 48731
)

$ErrorActionPreference = "Stop"

function Send-Line($stream, $writer, $obj) {
    $json = $obj | ConvertTo-Json -Compress -Depth 10
    Write-Host ">> $json"
    $writer.WriteLine($json)
    $writer.Flush()
}

function Read-Line($reader) {
    $line = $reader.ReadLine()
    if ($line) { Write-Host "<< $line" }
    return $line
}

try {
    $client = [System.Net.Sockets.TcpClient]::new("127.0.0.1", $Port)
    $stream = $client.GetStream()
    $reader = [System.IO.StreamReader]::new($stream)
    $writer = [System.IO.StreamWriter]::new($stream)
    $writer.AutoFlush = $false

    Write-Host "Connected to 127.0.0.1:$Port"
    Write-Host ""

    # 1. initialize
    $id = 1
    Send-Line $stream $writer @{
        jsonrpc = "2.0"
        id      = $id
        method  = "initialize"
        params  = @{
            protocolVersion = "2024-11-05"
            capabilities    = @{}
            clientInfo      = @{ name = "mcp-smoke"; version = "0.1.0" }
        }
    }
    Read-Line $reader
    Write-Host ""

    # 2. notifications/initialized (notification — no response expected)
    Send-Line $stream $writer @{
        jsonrpc = "2.0"
        method  = "notifications/initialized"
    }
    Write-Host "(notification sent — no response expected)"
    Write-Host ""

    # 3. tools/list
    $id++
    Send-Line $stream $writer @{
        jsonrpc = "2.0"
        id      = $id
        method  = "tools/list"
    }
    Read-Line $reader
    Write-Host ""

    # 4. tools/call — get_backend_status (safe, read-only)
    $id++
    Send-Line $stream $writer @{
        jsonrpc = "2.0"
        id      = $id
        method  = "tools/call"
        params  = @{
            name      = "get_backend_status"
            arguments = @{}
        }
    }
    Read-Line $reader
    Write-Host ""

    # 5. ping
    $id++
    Send-Line $stream $writer @{
        jsonrpc = "2.0"
        id      = $id
        method  = "ping"
    }
    Read-Line $reader
    Write-Host ""

    Write-Host "Smoke test passed."

} catch {
    Write-Host "ERROR: $_" -ForegroundColor Red
    exit 1
} finally {
    if ($client) { $client.Close() }
}
