# OctoLink 0.1.7 更新说明

发布日期：2026-07-15

## 重点变化

本版主要围绕新的 Agent 工作流、PID 调参能力、Claude Design 风格 UI 对齐，以及 MCP 打开后卡顿问题做集中修复。

### Dashboard 和侧边栏

- 重做 Dashboard 主界面视觉，使整体布局、间距、色彩和 Claude Design 参考稿保持一致。
- 简化左侧功能组件栏，将低频入口收纳到工具栏，保留高频主流程。
- 调整右侧数据源、监视变量、组件卡片的密度和宽度，减少拥挤感。
- 将数据源变量卡片改为更扁平的结构，降低卡片高度，避免样图截断和信息挤压。

### OctoPet / Agent Inspector

- 按 Claude Design 参考稿重做 OctoPet 相关窗口。
- 修复部分窗口重复显示 OctoPet 的问题。
- 重做 Agent Inspector 视觉和布局，使其更接近独立 IDE 式调试窗口。

### PID Agent Tuner

- 新增 PID Agent 调参工作台，入口放在顶部工具菜单，不占用侧边栏。
- 支持 OpenAI 兼容接口配置，API Key、模型和 Base URL 可在设置中编辑。
- PID 调参窗口支持：
  - 变量映射；
  - 本地建议；
  - API Agent 建议；
  - 安全限幅；
  - 增益写入前确认；
  - Agent 对话式交互。
- 变量选择改为候选变量选择窗口，候选来源包括 ELF 符号、GDB 变量和数据流变量，不再依赖手写输入框。
- Agent 返回没有新映射时，不再吞掉回答，会保留说明并保持当前配置不变。
- 改进 API 错误提示，能区分余额不足、空响应、解码失败和普通请求失败。
- PID 页面重构为明确的 IDE 三栏：左侧回路/变量/安全，中间波形/性能/历史，右侧按时间正序排列的 Agent 对话。
- 变量映射增加订阅回执与实时健康状态；ELF 候选被接受后会自动加入主窗口 Watch，并在 GDB 连接后自动采样。
- Agent 映射和限幅建议改为差异预览，用户确认前不会修改当前配置，也不会声称已经完成映射。
- 增益应用改为原子事务：一次暂停目标、读取旧值、批量写入、逐项读回；失败自动恢复，成功后按原状态恢复运行。
- 新增基线、写后观测、RMS/IAE/ISE/超调/上升时间/稳定时间/饱和/噪声/采样健康比较，以及最近一次事务回滚。
- Agent 请求支持真实后端取消和空答复受控重试；项目上下文读取限制在高相关源文件和固定字符预算内。
- PID 遥测改为增量快照、时间戳去重、请求防重入和后台降频，降低工具窗口常驻开销。

### Agent 和 MCP 调试

- 强化 MCP 工具和 Agent 后端逻辑，减少同步 GDB 读取对运行中目标的干扰。
- 增加面向调参的 telemetry 工作流，优先使用已有采样窗口判断趋势，而不是反复读取单个瞬时值。
- 改进 Agent 对“调整当前参数”“映射到某类控制环”等自然语言请求的处理方式，避免只做表面回复。
- 增强 Agent Debug Inspector 的时间线、上下文和调试状态展示。

### ELF / GDB 变量解析

- 新增直接 DWARF 变量索引，不再只依赖 `info variables` 文本正则；可补全命名空间变量、类静态成员、文件静态变量和具有固定地址的函数内静态变量。
- 正确处理 GCC 常见的 `DW_AT_specification` 声明/定义分离形式，继承声明所在命名空间或类作用域，同时避免把真实定义误判为仅声明节点。
- 在线展开优先使用 GDB/MI variable object（`-var-create` / `-var-list-children` / `-var-info-path-expression`），支持 typedef、数组、指针、C++ 访问控制层及匿名 struct/union。
- GDB 不存在或 `info variables` 失败时，离线变量列表仍可从 ELF DWARF 返回结果；NM 和 `ptype` 保留为兼容降级路径。
- DWARF 索引增加文件指纹缓存，重复打开同一 ELF 时复用结果；单个损坏编译单元会被跳过并计数，不再中止整份索引。
- 新增 MCP 工具 `debug_list_variables` 和 `debug_inspect_variable`，Agent 可先从 ELF 选择准确表达式，再在目标停止时读取当前值并逐层展开。
- GDB 启动阶段启用 MI async、C++ demangle、pretty printer 和稳定的打印宽度，并等待初始化响应完成后再开放 UI/MCP 请求。

### MCP 性能修复

- 修复打开 MCP 面板后明显卡顿的问题。
- MCP 状态轮询改为轻量查询，不再每 5 秒触发完整 workspace health / permission policy / session health 检查。
- 自动轮询不再写入 MCP debug log，避免“轮询 -> 写日志 -> 触发渲染 -> 再轮询”的循环。
- 增加 MCP 刷新 in-flight guard，避免重复点击或定时器重叠导致并发请求堆积。
- 详细健康检查改为懒加载：展开 MCP 区域或手动刷新时才执行。
- GDB 日志改为批量事件推送，减少高频日志对 WebView 的压力；OctoPet 同时兼容新旧日志事件。
- MCP TCP server 支持多个本地客户端并发连接，并增加连接上限与 idle timeout，避免异常 client 长时间占用工作线程。

## 验证

- Rust 后端 152 个测试用例通过，其中包含真实 ARM ELF 的 DWARF 索引和“GDB 不存在时仍可列变量”回归测试。
- `cargo check --locked`、`cargo fmt --check` 和差异空白检查通过。
- TypeScript 类型检查通过。
- 前端生产构建通过。
- Tauri NSIS 安装包打包通过。
- 安装包路径：`src-tauri/target/release/bundle/nsis/OctoLink_0.1.7_x64-setup.exe`

## 已知说明

- 前端入口已按主窗口、Inspector、OctoPet 和 PID 工作台拆分加载；PID 窗口不再加载完整主界面脚本，生产构建已无 500 kB chunk 警告。
- MCP 详细健康检查现在不会在侧栏默认展开前主动执行；需要展开 MCP 区域或点击刷新查看完整路径、权限和会话健康信息。
- Agent 调参依赖当前项目是否已经提供有效变量、数据流或 GDB watch。没有遥测样本时，Agent 会给出映射/采样建议，但不会直接盲目调增益。
