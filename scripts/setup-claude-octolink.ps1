# setup-claude-octolink.ps1 - One-click OctoLink MCP + skill setup for a target project
#
# Configures a project directory so Claude Code can use OctoLink MCP tools.
# Does NOT modify any global Claude Desktop or Claude Code configuration.
#
# Usage:
#   pwsh scripts/setup-claude-octolink.ps1 -ProjectPath C:\path\to\my-embedded-project
#   pwsh scripts/setup-claude-octolink.ps1 -ProjectPath ./my-project -BuildProxy -InstallSkill
#   pwsh scripts/setup-claude-octolink.ps1 -ProjectPath ./my-project -Port 50000 -ConfigName my-octolink

param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectPath,

    [int]$Port = 48731,
    [string]$McpHost = "127.0.0.1",
    [string]$ProxyPath = "",
    [switch]$BuildProxy,
    [switch]$InstallSkill,
    [string]$ConfigName = "octolink"
)

$ErrorActionPreference = "Stop"

# ── Resolve paths ────────────────────────────────────────────────────────────

# Script lives in <repo>/scripts/, so repo root is one level up.
$RepoRoot = Split-Path $PSScriptRoot -Parent
$ProjectPath = Resolve-Path $ProjectPath -ErrorAction SilentlyContinue
if (-not $ProjectPath) {
    Write-Host "ERROR: ProjectPath '$ProjectPath' does not exist." -ForegroundColor Red
    exit 1
}

# Default proxy path: built binary in the OctoLink repo.
if (-not $ProxyPath) {
    $ProxyPath = Join-Path $RepoRoot "src-tauri\target\debug\octolink-mcp-proxy.exe"
}

# ── Optional: build the proxy ────────────────────────────────────────────────

if ($BuildProxy) {
    Write-Host "Building octolink-mcp-proxy..." -ForegroundColor Cyan
    Push-Location (Join-Path $RepoRoot "src-tauri")
    try {
        cargo build --bin octolink-mcp-proxy
        if ($LASTEXITCODE -ne 0) {
            Write-Host "ERROR: cargo build failed (exit $LASTEXITCODE)" -ForegroundColor Red
            exit 1
        }
    } finally {
        Pop-Location
    }
    Write-Host "Build succeeded.`n" -ForegroundColor Green
}

# Validate proxy exists.
if (-not (Test-Path $ProxyPath)) {
    Write-Host "ERROR: Proxy binary not found at: $ProxyPath" -ForegroundColor Red
    Write-Host "Run with -BuildProxy or build manually: cd src-tauri && cargo build --bin octolink-mcp-proxy" -ForegroundColor Yellow
    exit 1
}

$ProxyPath = (Resolve-Path $ProxyPath).Path

# ── 1. Generate MCP config JSON ──────────────────────────────────────────────

# Absolute path for the proxy command (required by MCP clients).
$mcpConfig = @{
    mcpServers = @{
        $ConfigName = @{
            type    = "stdio"
            command = $ProxyPath
            args    = @("--host", $McpHost, "--port", "$Port")
            env     = [PSCustomObject]@{}
        }
    }
} | ConvertTo-Json -Depth 5

$mcpConfigPath = Join-Path $ProjectPath "claude-octolink-mcp.json"
Set-Content -Path $mcpConfigPath -Value $mcpConfig -Encoding UTF8
Write-Host "[OK] MCP config  -> $mcpConfigPath" -ForegroundColor Green

# ── 2. Add MCP server to project .mcp.json ───────────────────────────────────
#     This is Claude Code's project-scoped MCP config (NOT global), safe to write.

$claudeDir = Join-Path $ProjectPath ".claude"
$projectMcpPath = Join-Path $ProjectPath ".mcp.json"

if (-not (Test-Path $claudeDir)) {
    New-Item -ItemType Directory -Path $claudeDir -Force | Out-Null
}

$projectMcp = $null
if (Test-Path $projectMcpPath) {
    try {
        $raw = Get-Content $projectMcpPath -Raw -Encoding UTF8
        $projectMcp = $raw | ConvertFrom-Json
    } catch {
        Write-Host "WARNING: Could not parse existing .mcp.json, will overwrite." -ForegroundColor Yellow
    }
}

if (-not $projectMcp) {
    $projectMcp = [PSCustomObject]@{}
}

if (-not $projectMcp.mcpServers) {
    $projectMcp | Add-Member -NotePropertyName "mcpServers" -NotePropertyValue ([PSCustomObject]@{}) -Force
}

$projectMcp.mcpServers | Add-Member -NotePropertyName $ConfigName -NotePropertyValue ([PSCustomObject]@{
    type    = "stdio"
    command = $ProxyPath
    args    = @("--host", $McpHost, "--port", "$Port")
    env     = [PSCustomObject]@{}
}) -Force

$projectMcp | ConvertTo-Json -Depth 5 | Set-Content -Path $projectMcpPath -Encoding UTF8
Write-Host "[OK] Project MCP -> $projectMcpPath" -ForegroundColor Green

# ── 3. Install skill ─────────────────────────────────────────────────────────

$skillSrc = Join-Path $RepoRoot "docs\skills\octolink-mcp\SKILL.md"
if (-not (Test-Path $skillSrc)) {
    Write-Host "WARNING: Skill source not found at $skillSrc, skipping skill install." -ForegroundColor Yellow
} else {
    # Primary: .claude/skills/ (Claude Code skill discovery)
    $skillDestDir = Join-Path $ProjectPath ".claude\skills\octolink-mcp"
    $skillDest = Join-Path $skillDestDir "SKILL.md"

    if ($InstallSkill) {
        New-Item -ItemType Directory -Path $skillDestDir -Force | Out-Null
        Copy-Item $skillSrc $skillDest -Force
        Write-Host "[OK] Skill       -> $skillDest" -ForegroundColor Green
    }

    # Secondary: project docs copy (works as fallback / human reference)
    $docsDir = Join-Path $ProjectPath "docs"
    if (-not (Test-Path $docsDir)) {
        New-Item -ItemType Directory -Path $docsDir -Force | Out-Null
    }
    $docsSkillDest = Join-Path $docsDir "octolink-mcp-skill.md"
    Copy-Item $skillSrc $docsSkillDest -Force
    Write-Host "[OK] Skill (doc) -> $docsSkillDest" -ForegroundColor Green
}

# ── 4. Generate CLAUDE_OCTOLINK.md ───────────────────────────────────────────

$claudeMd = @"
# OctoLink MCP Integration

This project is configured to use OctoLink MCP for embedded target debugging.

## Quick Start

1. Start the **OctoLink GUI** application.
2. Open **Agent Bridge** (sidebar icon) and click **Start MCP Server**.
3. The MCP server listens on ``${McpHost}:${Port}``.
4. The proxy binary is at: ``${ProxyPath}``

## Using with Claude Code

Claude Code is already configured via ``.mcp.json`` — the MCP server
``${ConfigName}`` should appear in your available tools automatically.

If you want to start Claude with the standalone config instead, run:

``````powershell
claude --mcp-config .\claude-octolink-mcp.json
``````

### Recommended Prompts

- "Read the current value of ``myVariable`` using OctoLink"
- "Set a breakpoint at ``main.c:42`` and continue to it"
- "Dump 64 bytes starting at ``0x20000000``"
- "Read RTOS task states safely"
- "Open serial port COM3 at 115200 baud"

### Safety Rules

- Read-only tools (``gdb_evaluate_expression``, ``read_memory_u32``, etc.) require no confirmation.
- Write/control tools (``write_gdb_variable``, ``target_continue``, ``serial_write``, etc.) require ``"confirm": true``.
- Always check ``get_debug_context`` before issuing commands.

## Skill Reference

The full OctoLink MCP skill is available at:

- ``.claude/skills/octolink-mcp/SKILL.md`` (installed when ``-InstallSkill`` is used)
- ``docs/octolink-mcp-skill.md`` (human-readable copy)

## Manual MCP Config Reference

If you need to configure another MCP client, use the config in ``claude-octolink-mcp.json``:

``````json
$($mcpConfig)
``````
"@

$claudeOctolinkPath = Join-Path $ProjectPath "CLAUDE_OCTOLINK.md"
Set-Content -Path $claudeOctolinkPath -Value $claudeMd -Encoding UTF8
Write-Host "[OK] Guide       -> $claudeOctolinkPath" -ForegroundColor Green

# ── Done ─────────────────────────────────────────────────────────────────────

Write-Host ""
Write-Host "=== Setup complete ===" -ForegroundColor Cyan
Write-Host "Project: $ProjectPath"
Write-Host "Proxy:   $ProxyPath"
Write-Host "Server:  ${McpHost}:${Port}"
Write-Host "Config:  $ConfigName"
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  1. Start OctoLink GUI -> Agent Bridge -> Start MCP Server"
Write-Host "  2. Open Claude Code in $ProjectPath"
Write-Host "  3. The '$ConfigName' MCP tools are configured in .mcp.json"
Write-Host "  4. If needed, run: claude --mcp-config .\claude-octolink-mcp.json"
Write-Host ""
