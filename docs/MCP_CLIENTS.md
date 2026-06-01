# Connecting MCP Clients to OctoLink

This guide shows how to connect common MCP clients to OctoLink via the `octolink-mcp-proxy` stdio bridge.

## Prerequisites

Before configuring any client, complete these steps in order:

1. **Start the OctoLink GUI** - open the application.
2. **Open Agent Bridge** - click the sidebar icon.
3. **Start the MCP Server** - click **Start MCP Server** in the Agent Bridge modal. The status dot turns green when ready.
4. **Build the proxy** (once):

```bash
cd src-tauri
cargo build --bin octolink-mcp-proxy
```

The binary lands at `src-tauri/target/debug/octolink-mcp-proxy` (or `.exe` on Windows).

> **Safety reminder:** The server binds to `127.0.0.1` only - no remote access unless you explicitly pass a different `--host`. Tools that modify state (`target_continue`, `serial_write`, etc.) require `"confirm": true` in every call.

---

## One-Click Project Setup (Claude Code)

A setup script configures a target project directory with OctoLink MCP and skill in one step. It writes only to the target project — no global config is touched.

```powershell
# Basic: configure a project with defaults (port 48731, localhost)
pwsh scripts/setup-claude-octolink.ps1 -ProjectPath C:\path\to\my-embedded-project

# Build the proxy first, then configure
pwsh scripts/setup-claude-octolink.ps1 -ProjectPath ./my-project -BuildProxy

# Install skill to .claude/skills/ for auto-discovery
pwsh scripts/setup-claude-octolink.ps1 -ProjectPath ./my-project -InstallSkill

# Custom port and config name
pwsh scripts/setup-claude-octolink.ps1 -ProjectPath ./my-project -Port 50000 -ConfigName my-octolink
```

The script generates:

| File | Purpose |
|------|---------|
| `claude-octolink-mcp.json` | Standalone MCP config (reference / other clients) |
| `.mcp.json` | Project-scoped MCP server entry for Claude Code |
| `.claude/skills/octolink-mcp/SKILL.md` | Skill for Claude Code auto-discovery (`-InstallSkill`) |
| `docs/octolink-mcp-skill.md` | Human-readable skill copy (always created) |
| `CLAUDE_OCTOLINK.md` | Quick-start guide for Claude in this project |

After setup, open the target project in Claude Code — the `octolink` MCP tools appear automatically when the OctoLink GUI MCP server is running.

You can also start Claude explicitly with the generated standalone config:

```powershell
claude --mcp-config .\claude-octolink-mcp.json
```

---

## Claude Desktop

Add an entry to `claude_desktop_config.json`:

**macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
**Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "octolink": {
      "command": "/absolute/path/to/octolink-mcp-proxy",
      "args": ["--port", "48731"]
    }
  }
}
```

On Windows use the full `.exe` path, e.g. `C:\Users\you\path\to\octolink-mcp-proxy.exe`.

Restart Claude Desktop after saving. The OctoLink tools should appear in the tools list.

For better Claude behavior, also give it the project skill at:

```text
docs/skills/octolink-mcp/SKILL.md
```

The skill tells Claude to prefer `get_debug_context`, `gdb_read_expressions_safe`, and `write_gdb_variable` with `confirm:true` for safe hardware debugging workflows.

---

## MCP Inspector

The official [MCP Inspector](https://github.com/modelcontextprotocol/inspector) launches a browser UI for interactive testing.

```bash
npx @modelcontextprotocol/inspector \
  /absolute/path/to/octolink-mcp-proxy --port 48731
```

This opens a local web page where you can:

- Run the **initialize** handshake.
- Browse available tools via **tools/list**.
- Call any tool interactively (e.g. `get_debug_context`, `gdb_evaluate_expression`).

For state-changing tools, remember to pass `"confirm": true` in the arguments JSON.

---

## Raw PowerShell Smoke Test

A quick end-to-end check without any third-party client:

```powershell
# Make sure the proxy binary exists
$proxy = "src-tauri/target/debug/octolink-mcp-proxy.exe"

# Pipe three JSON-RPC messages: initialize, notification, tools/list
@(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"quick-check","version":"0.1"}}}'
  '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
) -join "`n" | & $proxy --port 48731
```

You should see JSON responses on stdout. A more complete script lives at `scripts/mcp-proxy-smoke.ps1`:

```powershell
pwsh scripts/mcp-proxy-smoke.ps1              # defaults: 127.0.0.1:48731
pwsh scripts/mcp-proxy-smoke.ps1 -Port 50000
pwsh scripts/mcp-proxy-smoke.ps1 -Build        # cargo build first, then test
```

The script validates the initialize response and tools/list output, then exits `0` on success.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Proxy exits with code 2 | MCP server not running | Open Agent Bridge - >Start MCP Server |
| `tools/call` returns "confirm required" | Missing `confirm` flag | Add `"confirm": true` to arguments |
| Claude Desktop shows no tools | Config path wrong or app not restarted | Verify JSON path, restart Claude |
| `cargo build` fails | Rust toolchain missing | Install via [rustup.rs](https://rustup.rs) |

