use std::fs;
use std::path::Path;

use crate::types::{SetupClaudeProjectRequest, SetupClaudeProjectResult};

const SKILL_SOURCE: &str = include_str!("../../../docs/skills/octolink-mcp/SKILL.md");

#[tauri::command]
pub fn setup_claude_octolink_project(
    request: SetupClaudeProjectRequest,
) -> Result<SetupClaudeProjectResult, String> {
    let project = Path::new(&request.project_path);
    if !project.is_dir() {
        return Ok(SetupClaudeProjectResult {
            success: false,
            project_path: request.project_path.clone(),
            proxy_path: String::new(),
            mcp_host: String::new(),
            port: 0,
            config_name: String::new(),
            files_generated: vec![],
            error: Some(format!("Project path does not exist: {}", request.project_path)),
        });
    }

    let port = request.port.unwrap_or(48731);
    let mcp_host = request.mcp_host.unwrap_or_else(|| "127.0.0.1".to_string());
    let config_name = request.config_name.unwrap_or_else(|| "octolink".to_string());

    // Resolve proxy path — default to the built binary next to the OctoLink repo.
    let proxy_path = request.proxy_path.unwrap_or_else(|| {
        // Try to locate relative to the OctoLink app's own directory.
        // The app binary lives in src-tauri/target/debug/, so the proxy is a sibling.
        let app_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf()))
            .unwrap_or_default();
        let candidate = app_dir.join("octolink-mcp-proxy.exe");
        if candidate.exists() {
            candidate.to_string_lossy().to_string()
        } else {
            // Fallback: just a name, user can override.
            "octolink-mcp-proxy.exe".to_string()
        }
    });

    let proxy_path_display = proxy_path.replace('\\', "/");
    let mut files_generated: Vec<String> = Vec::new();

    // ── 1. claude-octolink-mcp.json (standalone MCP config) ──────────────
    let standalone_config = serde_json::json!({
        "mcpServers": {
            &config_name: {
                "type": "stdio",
                "command": &proxy_path,
                "args": ["--host", &mcp_host, "--port", port.to_string()],
                "env": {}
            }
        }
    });
    let standalone_path = project.join("claude-octolink-mcp.json");
    write_json(&standalone_path, &standalone_config)?;
    files_generated.push("claude-octolink-mcp.json".to_string());

    // ── 2. .mcp.json (Claude Code project-scoped MCP config) ────────────
    let mcp_json_path = project.join(".mcp.json");
    let mut project_mcp: serde_json::Value = if mcp_json_path.exists() {
        let raw = fs::read_to_string(&mcp_json_path)
            .map_err(|e| format!("Failed to read .mcp.json: {e}"))?;
        serde_json::from_str(&raw).unwrap_or(serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    let servers = project_mcp
        .as_object_mut()
        .ok_or_else(|| "Invalid .mcp.json structure".to_string())?
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));

    if let Some(obj) = servers.as_object_mut() {
        obj.insert(
            config_name.clone(),
            serde_json::json!({
                "type": "stdio",
                "command": &proxy_path,
                "args": ["--host", &mcp_host, "--port", port.to_string()],
                "env": {}
            }),
        );
    }
    write_json(&mcp_json_path, &project_mcp)?;
    files_generated.push(".mcp.json".to_string());

    // ── 3. docs/octolink-mcp-skill.md (human-readable skill copy) ───────
    let docs_dir = project.join("docs");
    fs::create_dir_all(&docs_dir)
        .map_err(|e| format!("Failed to create docs dir: {e}"))?;
    let docs_skill_path = docs_dir.join("octolink-mcp-skill.md");
    fs::write(&docs_skill_path, SKILL_SOURCE)
        .map_err(|e| format!("Failed to write docs/octolink-mcp-skill.md: {e}"))?;
    files_generated.push("docs/octolink-mcp-skill.md".to_string());

    // ── 4. .claude/skills/octolink-mcp/SKILL.md (optional) ─────────────
    if request.install_skill.unwrap_or(false) {
        let skill_dir = project.join(".claude").join("skills").join("octolink-mcp");
        fs::create_dir_all(&skill_dir)
            .map_err(|e| format!("Failed to create .claude/skills dir: {e}"))?;
        let skill_path = skill_dir.join("SKILL.md");
        fs::write(&skill_path, SKILL_SOURCE)
            .map_err(|e| format!("Failed to write SKILL.md: {e}"))?;
        files_generated.push(".claude/skills/octolink-mcp/SKILL.md".to_string());
    }

    // ── 5. CLAUDE_OCTOLINK.md (integration guide) ───────────────────────
    let guide = format!(
        r#"# OctoLink MCP Integration

This project is configured to use OctoLink MCP for embedded target debugging.

## Quick Start

1. Start the **OctoLink GUI** application.
2. Open **Agent Bridge** (sidebar icon) and click **Start MCP Server**.
3. The MCP server listens on `{mcp_host}:{port}`.
4. The proxy binary is at: `{proxy_path_display}`

## Using with Claude Code

Claude Code is already configured via `.mcp.json` — the MCP server
`{config_name}` should appear in your available tools automatically.

If you want to start Claude with the standalone config instead, run:

````powershell
claude --mcp-config .\claude-octolink-mcp.json
````

### Recommended Prompts

- "Read the current value of `myVariable` using OctoLink"
- "Set a breakpoint at `main.c:42` and continue to it"
- "Dump 64 bytes starting at `0x20000000`"
- "Read RTOS task states safely"
- "Open serial port COM3 at 115200 baud"

### Safety Rules

- Read-only tools (`gdb_evaluate_expression`, `read_memory_u32`, etc.) require no confirmation.
- Write/control tools (`write_gdb_variable`, `target_continue`, `serial_write`, etc.) require `"confirm": true`.
- Always check `get_debug_context` before issuing commands.

## Skill Reference

The full OctoLink MCP skill is available at:

- `.claude/skills/octolink-mcp/SKILL.md` (installed when `installSkill` is enabled)
- `docs/octolink-mcp-skill.md` (human-readable copy)
"#
    );
    let guide_path = project.join("CLAUDE_OCTOLINK.md");
    fs::write(&guide_path, guide)
        .map_err(|e| format!("Failed to write CLAUDE_OCTOLINK.md: {e}"))?;
    files_generated.push("CLAUDE_OCTOLINK.md".to_string());

    Ok(SetupClaudeProjectResult {
        success: true,
        project_path: request.project_path,
        proxy_path: proxy_path.clone(),
        mcp_host,
        port,
        config_name,
        files_generated,
        error: None,
    })
}

fn write_json(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("JSON serialize error: {e}"))?;
    fs::write(path, json)
        .map_err(|e| format!("Failed to write {}: {e}", path.display()))
}
