# Debug Flow：本地确定性调试流程

Debug Flow 用来解决 Agent 响应延迟不适合实时控制的问题。Agent 只负责生成一份声明式流程；OctoLink 在启动前校验整份流程，用户一次授权后，由本地执行器按单调时钟完成调度、采样、条件判断与停机。

## 第一版边界

- `read`：读取一组 GDB 表达式，可选择短暂停机读取并恢复。
- `waitUntil`：按固定周期读取数值表达式，满足条件后可让 MCU 保持停止。
- `halt` / `continue`：显式改变目标状态。
- `delay`：本地等待，不依赖 Agent 继续响应。
- `log`：在审计记录中插入说明。
- 每份流程必须声明总时长、最坏读取次数和审计记录数量上限。
- 同一时刻只允许一个改变目标状态的 Debug Job，不能与烧录或其他流程并发抢占 GDB。
- 流程开始计时前必须先取得 GDB 命令通道；5 秒内无法取得时直接失败，避免排队时间破坏 `atMs` 语义。单步内所有读取共享同一个截止时间，而不是每个变量重新获得完整超时。
- 可能暂停或继续目标的步骤至少要预留 5 秒；本地执行器在状态切换前再次检查剩余预算，不会在截止时间前几毫秒才发起一次多级停机。失败后的目标状态恢复以安全为先，可能占用额外的收尾时间。
- 第一版不允许循环、任意代码、Shell、动态工具调用、写变量、复位或烧录。这些能力必须在后续版本中通过单独的许可等级和静态上限引入。
- `read` 和 `waitUntil` 的表达式采用保守只读子集：v1 只支持标量符号、直接字段链和寄存器（如 `motor.temperature`、`control.feedback.speed`、`$pc`）；数组、指针解引用、运算、赋值、函数调用、字符串和强制类型转换都被拒绝，避免借“读取”产生隐藏副作用。

## MCP 使用顺序

1. `debug_flow_validate`：只编译校验，不操作 MCU。
2. `debug_session_takeover`：根据校验结果获取 `observe_only` 或 `allow_halt` 租约。
3. `debug_flow_start`：携带完整流程和 `confirm: true`，一次授权启动本地 Job。
4. `debug_flow_get`：查看当前步骤和有界审计日志。
5. 必要时调用 `debug_flow_cancel`。取消由本地执行器在等待、轮询和 GDB 操作之间协作完成。原连接断开后，新连接需经用户明确授权取得 `allow_halt` 租约，才能接管取消。

启动后的流程不会依赖 Agent 后续响应。授权只覆盖提交时已经完整校验的文档，执行期间不能插入新步骤。

## 示例

```json
{
  "schemaVersion": "octolink.debug-flow/v1",
  "name": "温度越限停机并保留现场",
  "limits": {
    "maxDurationMs": 30000,
    "maxReads": 350,
    "maxAuditEvents": 500
  },
  "steps": [
    {
      "id": "baseline",
      "atMs": 100,
      "timeoutMs": 6000,
      "kind": "read",
      "expressions": ["motor.temperature", "motor.current"],
      "haltIfRunning": true,
      "resumeAfter": true
    },
    {
      "id": "temperature-guard",
      "atMs": 200,
      "timeoutMs": 20000,
      "kind": "waitUntil",
      "expression": "motor.temperature",
      "comparison": "gte",
      "value": 80,
      "pollIntervalMs": 100,
      "haltIfRunning": true,
      "resumeBetweenPolls": true,
      "stopOnMatch": true,
      "failOnTimeout": false
    },
    {
      "id": "capture-after-stop",
      "timeoutMs": 2000,
      "kind": "read",
      "expressions": ["motor.temperature", "motor.current", "$pc"],
      "haltIfRunning": false,
      "resumeAfter": false
    }
  ]
}
```

`atMs` 是相对流程启动时刻的时间，不是墙上时钟时间。所有 `atMs` 必须单调不减，避免步骤顺序含糊。流程运行期间会独占 GDB 命令通道，前端轮询、原始 MI 与其他 MCP 调试命令不会插入步骤之间。

## 后续建议

- 将普通 GDB 轮询与固件侧 Tracepoint/采样缓冲区统一为相同的信号源接口，降低停机采样对实时系统的扰动。
- 增加“安全写入”动作，但必须使用变量白名单、范围、变化率、回读验证和自动回滚策略，且采用独立授权等级。
- 引入有限次数的 `repeat` 和状态机分支；编译器必须能静态证明最大步骤数、最长时间和最大 I/O 数。
- 支持从流程生成可复现工件：原始脚本、固件哈希、OpenOCD 配置哈希、采样数据、审计日志和终止原因。
- 真正的硬实时保护仍应放在 MCU 固件或外部安全控制器内；Debug Flow 适合毫秒至秒级的调试自动化，不应充当产品安全联锁。
