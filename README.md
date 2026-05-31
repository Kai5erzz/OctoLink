# OctoLink

嵌入式调试与实时变量监控桌面应用。基于 Tauri v2 + React 19 + TypeScript 构建，封装 OpenOCD + GDB 后端，提供变量读写、实时波形、仪表盘画布、串口终端、流解码等一体化调试体验。

## 前端架构

| 层 | 技术 |
|---|---|
| 框架 | React 19.1 + TypeScript 5.8 |
| 桌面壳 | Tauri v2（Rust 后端） |
| 构建 | Vite 7 + pnpm |
| 状态管理 | 纯 React `useState`/`useRef`/`useEffect`，无 Redux/Zustand |
| 通信 | Tauri `invoke()` / `listen()`，封装于 `src/app/tauriApi.ts` |
| 样式 | 原生 CSS（`src/styles/` 目录），无 CSS Modules / Tailwind |
| 窗口 | 1600×950 默认尺寸，无边框自定义标题栏 |

**状态流向**：`App.tsx`（~1377 行）编排约 50 个自定义 Hooks，所有 Hooks 返回 state + setter，由 `App.tsx` 统一组装后以 props 分发给各组件。

## 目录结构

```
src/
├── App.tsx                    # 主入口，编排所有 Hooks 并向下传递 props
├── main.tsx                   # React 渲染入口
├── app/                       # 自定义 Hooks + 工具模块（~62 文件）
│   ├── use*.ts                #   各功能 Hooks（见下表）
│   ├── *Helpers.ts / *Utils.ts#   工具函数
│   ├── tauriApi.ts            #   Tauri invoke 调用统一封装
│   ├── i18n.ts                #   中英文翻译字典
│   └── constants.ts           #   设备配置、图表颜色等常量
├── components/                # UI 组件，按功能域分目录
│   ├── agent/                 #   Agent Bridge 模态框
│   ├── command/               #   命令面板
│   ├── console/               #   日志控制台
│   ├── dashboard/             #   仪表盘画布 + 小部件
│   ├── data/                  #   数据源面板
│   ├── debug/                 #   调试快照查看器
│   ├── device/                #   设备连接 / 工具面板
│   ├── devtools/              #   开发者工具（表达式求值、CPUID、自定义 MI 指令）
│   ├── layout/                #   顶部栏、左侧标签栏、侧边栏、模态编排
│   ├── plot/                  #   实时波形绘制（Canvas 2D）
│   ├── serial/                #   串口终端
│   ├── settings/              #   设置模态框
│   ├── stream/                #   流数据面板
│   ├── symbols/               #   ELF 符号浏览器
│   ├── ui/                    #   通用 UI 原语（拖拽幽灵、Toast）
│   ├── variables/             #   变量选择器、Watch 侧边栏
│   ├── watch/                 #   Watch 标签面板
│   └── workspace/             #   工作区重命名对话框
├── styles/                    # CSS 文件（topbar / console / watch / variables / dashboard / serial / modals / plot / layout）
├── types/                     # TypeScript 类型定义（gdb / serial / plot / dashboard / workspace / symbols）
└── assets/                    # 静态资源
```

## 核心功能

### 工作区 / 配置文件

管理可复现的调试环境。配置文件 `.octolink.json` 存储设备配置、Watch 变量、波形设置和 UI 偏好；工作区在此基础上额外保存仪表盘画布、串口配置、流变量、符号缓存和布局状态。支持最近打开、导入导出、脏标记追踪。

| Hooks | 职责 |
|---|---|
| `useWorkspaceFileActions` | 工作区新建 / 打开 / 保存 / 另存为 |
| `useWorkspaceRename` | 工作区重命名对话框状态 |
| `useProfileFileActions` | 配置文件新建 / 打开 / 保存 / 导出 CSV |
| `useProfileUI` | 配置文件路径、名称、脏标记、最近列表 |
| `useStartupProfileRestore` | 启动时从 localStorage 恢复上次使用的配置文件 |
| `useSession` | 会话保存 / 打开 / 新建，会话标记 |

### OpenOCD / GDB 调试后端

管理 OpenOCD 生命周期（启动 / 停止 / 强杀）和 GDB MI 协议通信，支持目标连接 / 断开、继续 / 中断 / 复位。设备配置支持 CMSIS-DAP、ST-Link、J-Link 适配器，主要面向 STM32H7。

| Hooks | 职责 |
|---|---|
| `useDeviceDebugActions` | OpenOCD / GDB 启停、目标控制 |
| `useDebugRuntimeState` | 运行时状态、加载、错误、日志、ELF 路径、轮询状态 |
| `useDeviceConfigState` | 设备 / 工具链 / OpenOCD 配置 |

### Watch 变量（含写入回读）

通过 GDB 实时读写目标芯片变量，支持多种轮询模式（`gdb_display_poll`、`halted_snapshot`、`sample_running`、`halt_read_resume`、`running_read`、`openocd_memory_sample`）。写入后自动回读校验——`WriteGdbVariableResult` 包含 `requestedValue`、`verified`（布尔）和 `readBackValue` 字段。支持 u32 / i32 / float / u16 / i16 / u8 / i8 / raw 类型。

| Hooks | 职责 |
|---|---|
| `useWatchActions` | 添加 / 删除 / 清空 Watch、写入变量、轮询启停、图表历史管理 |
| `useWatchState` | Watch 变量列表、写入草稿、轮询状态、过滤器、会话追踪 |
| `useWatchGroupMode` | Watch 侧边栏分组模式切换 |
| `useRecentAddedExpressions` | 最近添加的 Watch 表达式历史 |

### 串口 / 流

串口终端支持文本 / 十六进制 / 混合视图，可配置波特率 / 数据位 / 停止位 / 校验 / 流控。解码模式包括 `raw`、`line_kv`（键=值行）、`json_lines`、`octolink_binary`（自定义带 CRC 二进制协议）。解码后的流变量可与 GDB Watch 变量一同绑定到波形和仪表盘。

| Hooks | 职责 |
|---|---|
| `useSerialState` | 串口设置（端口、波特率、解码器、终端 UI 状态） |
| `useSerialHandlers` | 串口开关、终端收发、流解码、演示数据注入 |

### 实时波形

基于 Canvas 2D 的时序绘图。X 轴模式：`auto_fit` / `rolling_window` / `full_history`；Y 轴缩放：`global` / `per_channel` / `stacked`。支持双游标测量、会话标记、视口冻结、CSV 导出（宽表 / 长表）。数据源可混合 GDB Watch 和串口流。

| Hooks | 职责 |
|---|---|
| `useChartState` | 图表历史引用、可见 ID、通道配置、版本计数器 |
| `usePlotDisplayConfig` | 显示设置（Y 缩放、X 模式、游标、冻结、窗口秒数） |
| `usePlotChannelConfig` | 每通道配置（颜色、线宽、Y 模式、可见性） |
| `usePlotAutofitListener` | 波形自适应事件监听 |

### 仪表盘画布

网格化画布，拖放式小部件布局。部件类型：`numeric_card`（数值卡）、`bitfield`（位域查看器）、`live_plot`（内嵌波形）、`bar_array`（条形数组）、`matrix`（矩阵）、`status_led`（状态 LED）、`raw_text`（原始文本）。支持完整撤销 / 重做栈、剪贴板、多选、框选、对齐 / 分布 / 等距 / 整理排列。仪表盘文件 `.octodash.json` 可独立保存加载。

| Hooks | 职责 |
|---|---|
| `useDashboardState` | 画布模式、状态、路径、脏标记 |
| `useDashboardEditor` | 撤销 / 重做、部件选择、排列、剪贴板、右键菜单 |
| `useDashboardInteractions` | 拖放、部件移动 / 缩放、表达式绑定、框选 |
| `useDashboardKeyboardShortcuts` | 键盘快捷键（Ctrl+Z / C / V / Delete 等） |
| `useDashboardFileActions` | 仪表盘文件新建 / 保存 / 另存为 / 打开 |
| `useDashboardDerivedData` | 合并 GDB Watch + 串口流数据供部件和波形使用 |

### 变量 / 符号浏览器

符号浏览器通过 `nm` 从 ELF 文件加载符号，按类型（变量 / 函数）过滤，查询 GDB 类型。变量选择器以树形视图展示全局变量，按源文件分组，支持结构体 / 数组的惰性展开。符号和类型信息有缓存机制避免重复查询。

| Hooks | 职责 |
|---|---|
| `useSymbolActions` | ELF 符号加载、GDB 类型解析、符号缓存 |
| `useVariablePickerActions` | 变量树加载、展开、搜索、添加到 Watch、源文件分组 |

### 命令面板

VS Code 风格模糊搜索命令面板（`Ctrl+P`），涵盖连接、Watch、波形、仪表盘、配置文件、工作区、会话、视图、工具等分组。

| Hooks | 职责 |
|---|---|
| `useCommandPalette` | 面板打开 / 查询 / 选择状态和过滤 |
| `useCommandActionsBridge` | 根据当前状态 + 回调构建命令列表 |

### Agent Bridge

周期性将完整调试状态写入 JSON 快照文件（默认间隔 1000ms），供外部 AI Agent 消费。快照包含：配置信息、设备状态、Watch 变量及历史、波形配置、仪表盘画布、变量树、GDB / OpenOCD 日志、所有错误。

| Hooks | 职责 |
|---|---|
| `useAgentBridge` | Agent Bridge 模态框状态 + localStorage 持久化 |
| `useAgentSnapshotWriter` | 构建并写入周期性 JSON 快照 |

## 其他 Hooks 一览

| Hook | 职责 |
|---|---|
| `useBackendLogEffects` | 订阅 Tauri 日志事件（GDB / OpenOCD），管理自动滚动 |
| `useDebugSnapshot` | 调试快照模态框打开 / 标签状态 |
| `useDevTools` | 开发者工具模态框（表达式求值、CPUID 读取、自定义 MI 指令） |
| `useLanguageTheme` | 语言（zh / en）和主题持久化 |
| `useLogUiState` | 日志面板可见性、活跃标签、自动滚动、详细模式 |
| `useToastStack` | Toast 通知系统 |
| `useTopMenu` | 顶部菜单栏活跃菜单状态 |
| `useVariablePickerLayout` | 变量选择器模态框可调窗格宽度 |
| `useWindowControls` | 自定义标题栏最小化 / 最大化 / 关闭 |
| `useWorkspaceLayout` | 可调工作区布局（左右面板宽度、控制台高度） |

## 工具模块

| 模块 | 职责 |
|---|---|
| `tauriApi.ts` | 所有 Tauri `invoke()` 调用的薄封装 |
| `i18n.ts` | 中英文翻译字典 |
| `constants.ts` | 设备配置、图表颜色、日志限制等常量 |
| `serialDecoders.ts` | 串口流解码器（line_kv / json_lines / octolink_binary） |
| `serialHandlers.ts` | 串口事件处理和终端行管理 |
| `dashboardUtils.ts` | 画布创建、部件工厂、布局辅助 |
| `dashboardBindingHelpers.ts` | 部件绑定创建和规范化 |
| `profileHelpers.ts` | 配置文件序列化和验证 |
| `workspaceHelpers.ts` | 工作区序列化、验证、迁移 |
| `workspaceUtils.ts` | 布局预设、CSV 转义、文件名清理 |
| `symbolCacheHelpers.ts` | 符号 / 类型缓存持久化和指纹 |
| `variableUtils.ts` | 变量类型推断、表达式解析、值格式化 |
| `watchHelpers.ts` | Watch 变量辅助（图表通道默认配置、值解析） |
| `filePickerHelpers.ts` | 文件选择器封装（`@tauri-apps/plugin-dialog`） |
| `keyboardHelpers.ts` | 键盘快捷键规范化和格式化 |
| `openocdHelpers.ts` | OpenOCD 命令构建辅助 |
| `sessionHelpers.ts` | 会话文件结构构建 |
| `toolPathHelpers.ts` | 工具链路径解析辅助 |

## 近期修复与改进

| 版本 | 日期 | 内容 |
|---|---|---|
| v0.92.2 | 2026-05-31 | 提取 `useDashboardEditor`、`useProfileUI`、`useSerialHandlers`、`useWorkspaceRename`、`useRecentAddedExpressions` 等 Hooks；TopBar 清理 |
| v0.92.1 | 2026-05-31 | 提取 `usePlotDisplayConfig` Hook |
| v0.92.0 | 2026-05-31 | **大规模重构**：App.css 拆分为按功能 CSS 文件，App.tsx 拆分为 ~30 个 Hooks；新增仪表盘编辑器（撤销 / 重做 / 剪贴板 / 排列）、会话系统、Agent Bridge、命令面板 |
| v0.91.0 | 2026-05-30 | 提升使用体验 |
| v0.90.4 | 2026-05-30 | 修复串口异常 |
| v0.90.3 | 2026-05-29 | 实时波形修复 |
| v0.90.2 | 2026-05-28 | 修复工作区异常 |

## 构建与验证

```bash
# 安装依赖
pnpm install

# 开发模式（仅前端，端口 1420）
pnpm dev

# 完整开发模式（Tauri 窗口 + 前端热更新）
pnpm tauri dev

# 类型检查 + 生产构建
pnpm build

# 预览构建产物
pnpm preview

# Tauri 生产构建（生成安装包）
pnpm tauri build
```

## 推荐开发环境

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
