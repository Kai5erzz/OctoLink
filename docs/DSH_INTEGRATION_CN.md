# OctoLink × DeepSeek Harness (DSH) 集成说明

本文记录如何把 OctoLink 的 MCP 与 skill 接入 DeepSeek Harness(以下简称 DSH),让 DSH 里的 Agent 获得 `mcp__octolink__*` 工具与 `octolink-mcp` 技能。

## 1. 原理

- OctoLink 的 MCP server 是 GUI 内跑在 `127.0.0.1:48731` 上的原始 TCP 服务(换行分隔 JSON-RPC),只能由 OctoLink GUI 的 **代理 → 启动 MCP** 打开。
- OctoLink 附带 `octolink-mcp-proxy.exe`,把 **stdio ↔ TCP** 双向桥接。
- DSH 自带 `@deepseek-ai/dsh-mcp-client` 插件(支持 stdio 与 streamable-http 两种传输),每个实例连一个 MCP server,工具注册为 `mcp__<serverName>__<原始名>`。这里用 stdio 传输 + proxy。
- DSH 的 skill 由 `dsh-skill-filesystem` 提供,按 rank 扫描 `~/.dsh/skills` 等根目录下的 `<name>/SKILL.md`(要求 kebab-case `name` + `description` frontmatter),OctoLink 自带的 `docs/skills/octolink-mcp/SKILL.md` 格式天然兼容,可直接整目录拷贝。

## 2. 已完成的配置(本机)

### 2.1 MCP 插件(固化在 DSH profile)

文件:`C:\Users\85095\.dsh\profiles\web\cordis.patch.yml`

```yaml
- insert:
    - id: mcp-octolink
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: octolink
        transport: stdio
        command: 'D:\User\Project\OctoLink\ver_000\octolink\src-tauri\target\release\octolink-mcp-proxy.exe'
        args: ['--host', '127.0.0.1', '--port', '48731']
        failOnStartupError: false
        reconnect:
          enabled: true
          initialDelayMs: 500
          maxDelayMs: 30000
          maxAttempts: 100000
```

要点:

- `failOnStartupError: false`:GUI 未开时插件照常激活(只是没有工具),不影响 DSH 启动。
- `maxAttempts: 100000`:GUI 的 MCP 是按需启动的,默认 10 次重连预算会在 GUI 离线几分钟后放弃("直到 HMR 重载或宿主重启")。调大后客户端持续每 ~30s 重试,GUI 启动后 **≤30s 自动接上,无需重启 DSH**。
- profile 的 `cordis.patch.yml` 被 DSH 热监听:编辑即生效(触发插件 disconnect→reconnect)。
- 工具名形如 `mcp__octolink__get_gdb_status`、`mcp__octolink__debug_preflight`、`mcp__octolink__telemetry_get_history` 等(约 60 个,与 docs/MCP.md 一致)。

### 2.2 Skill(固化在 DSH 用户技能根)

目录:`C:\Users\85095\.dsh\skills\octolink-mcp\`(由 `docs/skills/octolink-mcp/` 整体拷贝,含 SKILL.md、`profiles/` 两个信号清单、`agents/openai.yaml`)。

DSH 的文件系统 provider 监视该目录,新增/修改即时进入会话技能目录,无需重启。

## 3. 日常使用

1. 需要调试硬件时,打开 OctoLink GUI → 左侧 **代理** 页 → 确认端口 `48731` → **启动 MCP**。
2. DSH 里的 Agent 会在 30 秒内看到 `mcp__octolink__*` 工具,并可按需加载 `octolink-mcp` 技能。
3. 用完后在 GUI 停止 MCP 或直接关 GUI 即可;DSH 侧自动回到重试状态。

注意事项:

- GUI 里 MCP 端口如果改过,需要同步修改上面 YAML 的 `--port`。
- OctoLink 的 MCP 连接上限 8 个;残留的 `octolink-mcp-proxy.exe` 进程可能占用连接,排查时先清理(参见 README 排障一节)。
- proxy 对单次请求有 30s 读超时,极长操作(如大导出)可能超时,属已知边界。

## 4. 换机器 / 重建

1. 构建 proxy:`cd src-tauri && cargo build --release --bin octolink-mcp-proxy`。
2. 把第 2.1 节的 YAML 片段(把 `command` 改成实际路径)放入 `~/.dsh/profiles/web/cordis.patch.yml`(或 `~/.dsh/cordis.patch.yml` 让全部 profile 生效)。
3. 拷贝 `docs/skills/octolink-mcp` 到 `~/.dsh/skills/octolink-mcp`。
