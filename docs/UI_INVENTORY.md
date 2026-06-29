# OctoLink v0.1.6+1 — 完整 UI 元素清单

> 本文档为 Claude Design 重新设计 UI 提供全面参考。
> 技术栈: Tauri 2 + React 19 + TypeScript + Vite 7
> 双语: 中文 / English | 主题: Dark / Light

---

## 目录

1. [应用架构总览](#1-应用架构总览)
2. [窗口 1: 主窗口 (Main App)](#2-窗口-1-主窗口-main-app)
   - 2.1 [TopBar 顶部栏](#21-topbar-顶部栏)
   - 2.2 [LeftTabRail 左侧标签栏](#22-lefttabrail-左侧标签栏)
   - 2.3 [SidePanel 左侧面板](#23-sidepanel-左侧面板)
   - 2.4 [Center 中心区域](#24-center-中心区域)
   - 2.5 [Right Rail 右侧面板](#25-right-rail-右侧面板)
   - 2.6 [Bottom Console 底部控制台](#26-bottom-console-底部控制台)
   - 2.7 [Modals 弹窗对话框](#27-modals-弹窗对话框)
3. [窗口 2: Agent Debug Inspector](#3-窗口-2-agent-debug-inspector)
4. [窗口 3: OctoPet 桌面宠物](#4-窗口-3-octopet-桌面宠物)
5. [全局键盘快捷键](#5-全局键盘快捷键)
6. [Widget 类型清单](#6-widget-类型清单)
7. [i18n 键值统计](#7-i18n-键值统计)

---

## 1. 应用架构总览

```
┌─────────────────────────────────────────────────────────┐
│                    TopBar (顶部栏)                        │
│  Brand | Menu Bar | Workspace Chip | Status | WinCtrl   │
├────┬────────────────────────────────────────────────────┤
│    │                                                    │
│ L  │              Center (中心区)                         │
│ e  │   ClassicPlotPanel  或  DashboardCanvasPanel       │
│ f  │                                                    │
│ t  ├────────────────────────────────────────────────────┤
│    │           Right Rail (右侧栏)                       │
│ T  │   WidgetInspector / DataSource / WatchSidebar      │
│ a  │                                                    │
│ b  ├────────────────────────────────────────────────────┤
│    │         Bottom Console (底部控制台)                  │
│ R  │   GDB | OpenOCD | Serial | MCP  tabs              │
│ a  │                                                    │
│ i  │                                                    │
│ l  │                                                    │
├────┴────────────────────────────────────────────────────┤
│              独立弹窗 (Modals) 按需浮层                   │
└─────────────────────────────────────────────────────────┘
```

**3 个窗口入口:**
- `src/main.tsx` → `<App />` (主窗口)
- `src/inspector/main.tsx` → `<InspectorApp />` (调试窗口)
- `src/pet/OctoPetApp.tsx` → `<OctoPetApp />` (桌面宠物)

---

## 2. 窗口 1: 主窗口 (Main App)

### 2.1 TopBar 顶部栏

**文件:** `src/components/layout/TopBar.tsx`

#### Brand 品牌区
| 元素 | 类型 | 内容 |
|------|------|------|
| App Icon | `<img>` | `/icon.png` |
| Pet Bubble | `<span>` | `"ready"` 文字气泡 |
| Brand Title | `<span>` | `"OctoLink"` |
| Brand Subtitle | `<span>` | `"Embedded Debugging Bridge"` |

#### Menu Bar 菜单栏 (5 个顶级菜单)

**File 文件** 菜单:
| 菜单项 | 快捷键 | 操作 |
|--------|--------|------|
| New Workspace / 新建工作区 | — | `onNewWorkspace()` |
| Open Workspace... / 打开工作区... | — | `onOpenWorkspace()` |
| Save Workspace * / 保存工作区 | Ctrl+S | `onSaveWorkspace()` |
| Save As... / 另存为... | Ctrl+Shift+S | `onSaveWorkspaceAs()` |
| Rename Workspace... / 重命名工作区... | — | 打开重命名弹窗 |
| ── 分隔线 ── | | |
| Import Dashboard Only... / 仅导入仪表盘... | — | `onOpenDashboard()` |
| Export Dashboard Only... / 仅导出仪表盘... | — | `onSaveDashboardAs()` |
| Export Watch Data CSV... / 导出监视数据 CSV... | — | `onExportWatchDataCsv()` |
| ── 分隔线 ── | | |
| Recent Workspaces (最多5个) | — | 打开最近工作区 |
| ── 分隔线 ── | | |
| 提示文字: workspacePrimaryHint | — | 只读 |

**View 视图** 菜单:
| 菜单项 | 快捷键 | 操作 |
|--------|--------|------|
| Classic Workspace / 经典工作台 | — | 切换经典模式 |
| Dashboard Canvas / 仪表画布 | — | 切换仪表盘模式 |
| Widget Palette / 组件栏 | Ctrl+4 | 显示组件标签 |
| Stream Panel / 串口面板 | Ctrl+5 | 显示串口标签 |
| ── 分隔线 ── | | |
| Toggle Console / 切换控制台 | — | 显示/隐藏控制台 |
| GDB Console | — | 切换到 GDB 控制台 |
| OpenOCD Console | — | 切换到 OpenOCD 控制台 |
| Serial Console | — | 切换到 Serial 控制台 |
| ── 分隔线 ── | | |
| Reset Layout / 重置布局 | — | 恢复默认布局 |
| Layout Preset 子项 (动态) | — | 应用布局预设 |

**Variables 选择变量** 菜单:
| 菜单项 | 操作 |
|--------|------|
| Variable Picker / 选择变量 | 打开变量选择器 |
| Symbol Browser / 符号浏览器 | 打开符号浏览器 |
| ── 分隔线 ── | |
| Start Watch / 开始监视 | 开始监视 |
| Stop Watch / 停止监视 | 停止监视 |
| Clear Watch / 清空监视 | 清空监视 |

**Tools 工具** 菜单:
| 菜单项 | 快捷键 | 操作 |
|--------|--------|------|
| Command Palette / 命令面板 | Ctrl+K | 打开命令面板 |
| ── 分隔线 ── | | |
| Debug Snapshot / 调试快照 | — | 打开快照弹窗 |
| Agent Bridge / Agent 桥接 | — | 打开 Agent 桥接弹窗 |
| Agent Debug Inspector / Agent 调试窗口 | — | 打开调试窗口 |
| Claude Project Setup / Claude 项目配置 | — | 打开 Claude 配置弹窗 |
| Toggle DevTools / 切换开发者工具 | — | 打开 DevTools |
| ── 分隔线 ── | | |
| Export Watch Data CSV... | — | 导出 CSV |

**Settings 设置** 菜单: 直接打开设置弹窗，无下拉。

#### Workspace Title Chip 工作区标题
| 元素 | 类型 | 行为 |
|------|------|------|
| 前缀标签 | `<span>` | `t.workspaceTitlePrefix` + ":" |
| 工作区名 | `<span>` | `workspaceName` 或 "Untitled Workspace" |
| 脏标记 | `<span>` | " *" (当 `workspaceDirty`) |
| 编辑图标 | `<span>` | "✎" 铅笔图标 |
| 整个 chip | 可点击 | 打开重命名弹窗 |

#### Status Badges 状态指示器
| Badge | 文本模式 | CSS 类 |
|-------|---------|--------|
| OpenOCD | `OpenOCD: Ready/Starting/Stopped` | `debug-status-chip ready/warning/stopped` |
| GDB | `GDB: Connected/Running/Stopped` | `debug-status-chip ready/warning/stopped` |
| Target | `Target: Running/Stopped` | `debug-status-chip ready/stopped` |
| Watch (运行中) | `Watch: {interval}ms . S#{id}` | `debug-status-chip ready` |
| Watch (停止) | `t.watchStopped` | `debug-status-chip stopped` |

#### Window Controls 窗口控制
| 按钮 | 符号 | Tooltip | 操作 |
|------|------|---------|------|
| Minimize | "─" | "Minimize" | 最小化 |
| Maximize | "□" | "Maximize / Restore" | 最大化/还原 |
| Close | "×" | "Close" | 关闭 |

---

### 2.2 LeftTabRail 左侧标签栏

**文件:** `src/components/layout/LeftTabRail.tsx`

6 个标签按钮，每个带图标 + 快捷键提示:

| # | ID | 图标 (Unicode) | 中文 | English | 快捷键 |
|---|-----|---------------|------|---------|--------|
| 1 | `device` | 🔌 `\u{1F50C}` | 设备 | Device | Ctrl+1 |
| 2 | `variables` | 𝑥 `\u{1D465}` | 变量 | Variables | Ctrl+2 |
| 3 | `watch` | 👁 `\u{1F441}` | 监视 | Watch | Ctrl+3 |
| 4 | `widgets` | ▦ `\u{25A6}` | 组件 | Widgets | Ctrl+4 |
| 5 | `stream` | ⇄ `\u{21C4}` | 串口 | Stream | Ctrl+5 |
| 6 | `agent` | 🤖 `\u{1F916}` | 代理 | Agent | Ctrl+6 |

---

### 2.3 SidePanel 左侧面板

**文件:** `src/components/layout/SidePanelHeader.tsx`, `SidePanelContent.tsx`

每个标签对应一个面板，带标题和副标题:

| Tab | 标题 | 副标题 (中文) | 副标题 (English) |
|-----|------|-------------|-----------------|
| device | t.deviceTab | 连接、路径、状态 | Connect, Paths, Status |
| agent | t.agentBridge | AI 代理桥接控制 | Agent Bridge Control Hub |
| variables | 变量 | ELF 变量树与符号 | ELF Variable Tree & Symbols |
| watch | 监视 | 监视表达式与采样 | Watch Expressions & Sampling |
| widgets | t.widgetsTab | 仪表盘组件配置 | Dashboard Widget Config |
| stream | t.streamTab | 串口数据流 | Serial Data Stream |

#### 2.3.1 Device 设备面板

**文件:** `src/components/device/DeviceConnectionPanel.tsx`

**标题:** "Connect to Device" / "连接设备"

**输入字段:**
| 字段 | 类型 | Placeholder | 说明 |
|------|------|-------------|------|
| ELF Path | text + Browse | `path/to/file.elf` | ELF 文件路径 |
| OpenOCD CFG File | text + Browse | `path/to/openocd.cfg` | 自定义模式下 |
| Interface CFG | select 或 text | — | 接口配置 |
| Target CFG | select 或 text | — | 目标配置 |
| Device Profile | select | — | 设备配置预设 |
| Adapter Speed | text | — | 高级模式下 |

**设备配置预设 (4个):**
- Horco CMSIS-DAP Wireless / STM32H7
- CMSIS-DAP / STM32H7
- ST-Link / STM32H7
- J-Link / STM32H7

**状态指示器:**
| Badge | 状态值 | CSS 类 |
|-------|--------|--------|
| OCD | Ready / Starting / Stopped | badge-ok / badge-stale / badge-neutral |
| GDB | Connected / Running / Stopped | badge-ok / badge-stale / badge-neutral |
| Target | Running / Stopped / --- | badge-accent / badge-ok / badge-neutral |

**主按钮:** Connect to Device / Disconnect (动态标签 + loading 状态)

**高级配置区 (可折叠):**
- OpenOCD 按钮行: Start OpenOCD | Stop | Kill
- GDB 按钮行: Start GDB | Stop GDB | Connect
- 目标控制: Continue | Interrupt | Reset Halt | Reset Run
- 命令预览框

#### 2.3.2 Agent 代理面板

**文件:** `src/components/agent/AgentBridgeSidePanel.tsx`

**标题:** "Agent Bridge" / "Agent 桥接"

**输入字段:**
| 字段 | 类型 | 说明 |
|------|------|------|
| Enable Agent Bridge | checkbox | 启用/禁用开关 |
| Snapshot Path | text + Browse | 快照 JSON 路径 |
| Snapshot Interval | number (min 250) | 快照间隔 ms |
| MCP Port | number (1-65535) | MCP 服务端口 |
| Auto-Open Inspector | checkbox | 启动 MCP 时自动打开调试窗口 |

**按钮:**
| 按钮 | 样式 | 操作 |
|------|------|------|
| Refresh | btn-secondary | 刷新 MCP 健康状态 |
| Write Once | btn-accent | 写入一次快照 |
| Copy JSON | btn-secondary | 复制快照 JSON |
| Copy Agent Prompt | btn-secondary | 复制 Agent Prompt |
| MCP Start / Stop | btn-accent / btn-secondary | 启动/停止 MCP |
| MCP Refresh | btn-secondary | 刷新 MCP 状态 |
| Copy (Proxy/Smoke) | btn-secondary | 复制命令 |
| Check | btn-secondary | 检查工作区健康 |
| Copy Report | btn-secondary | 复制调试报告 |
| Open Inspector Window | btn-accent | 打开调试窗口 |
| Open Agent Bridge Modal | btn-secondary | 打开完整弹窗 |

**状态显示:**
- MCP 状态点 (running/stopped)
- 健康卡片 (degraded/needs_mcp)
- 健康网格: GDB, OpenOCD, Target, Timeout, Mode, Next
- 权限策略摘要
- 工作区健康行

#### 2.3.3 Variables 变量面板

**文件:** `src/components/variables/VariablesTabPanel.tsx`

**按钮:**
| 按钮 | 样式 | 操作 |
|------|------|------|
| Variable Picker / 选择变量 | btn-accent | 打开变量选择器 |
| Symbol Browser / 符号浏览器 | btn-secondary | 打开符号浏览器 |

**区域:**
- Recent Added (最近添加): 最多 8 个 chip，可拖拽
- Quick Templates (常用模板): 4 个 chip (`uwTick`, `ins_data.yaw`, `ins_data.roll`, `ins_data.pitch`)，可拖拽 + 点击添加

#### 2.3.4 Watch 监视标签面板

**文件:** `src/components/watch/WatchTabPanel.tsx`

**Add Watch 区域:**
| 元素 | 类型 | 说明 |
|------|------|------|
| Watch Input | text | Placeholder: "uwTick or ins_data.yaw" |
| Value Type | select | Auto / u32 / i32 / float / u16 / i16 / u8 / i8 / raw |
| Add 按钮 | btn-sm | 添加监视 |
| Browse Symbols | btn-secondary | 浏览符号 |

**Quick Templates:** 4 个模板 chip (同 Variables 面板)

**Recent Expressions:** 最多 5 个 chip，可拖拽

**Watch Mode 监视模式:**
| 模式值 | 显示名 |
|--------|--------|
| `gdb_display_poll` | GDB Display Poll (recommended) |
| `openocd_memory_sample` | OpenOCD Memory Sample |
| `halted_snapshot` | Halted Snapshot |
| `sample_running` | GDB Sample Running |
| `halt_read_resume` | Halt → Read → Resume |
| `running_read` | Running Read (Exp.) |

**Watch Controls:**
| 元素 | 类型 | 说明 |
|------|------|------|
| Start Watch | btn-accent | 开始监视 |
| Stop Watch | btn-danger | 停止监视 |
| Clear | btn-secondary | 清空 |
| Interval | number (100-10000) | 间隔 ms |

**Selected Variable 选中变量详情:**
- Expr, Type, Value, Status, Address, Success Count, Error Count, Last Error, Raw Response
- History 统计: History pts, Min, Max, Mean, Delta, Slope

**Plot Settings 曲线设置:**
| 控件 | 类型 |
|------|------|
| Visible in Plot | checkbox |
| Color | color picker |
| Line Width | range (0.5-5) |
| Y Mode | select (auto/manual) |
| Y Min / Y Max | number (手动模式) |
| Y Scale | range (0.25-8) |
| Reset Style | btn-secondary |

**Watch Summary 监视总览:**
- Variables, Enabled, Mode, Poll Status, Elapsed

#### 2.3.5 Widgets 组件面板

**文件:** `src/components/dashboard/WidgetGalleryPanel.tsx`

**标题:** "Widget Gallery" / "组件库"

**提示:** "Drag a component to the canvas" / "拖拽组件到画布"

**8 个组件卡片 (可拖拽):**
| 类型 | 图标 | 默认尺寸 | 标签 |
|------|------|---------|------|
| live_plot | 📈 | 8×8 | signal, multi-channel |
| numeric_card | 🔢 | 3×3 | scalar |
| bitfield | 🔲 | 4×4 | register |
| bar_array | 📊 | 4×5 | array, scalar |
| matrix | 🧊 | 5×6 | array, image |
| status_led | 💡 | 3×3 | status |
| variable_writer | ✍ | 4×4 | write, gdb |
| raw_text | 📝 | 4×4 | text |

**每个卡片包含:** 预览图 + 标题 + 描述 + 尺寸 + 标签

**Classic/Dashboard 切换按钮:** "Classic"/"经典" ↔ "Dashboard"/"仪表盘"

#### 2.3.6 Stream 串口面板

**文件:** `src/components/stream/StreamTabPanel.tsx`

**串口连接区:**
| 控件 | 类型 | 选项 |
|------|------|------|
| Serial Port | select | 动态端口列表 |
| Refresh Ports | btn | 刷新端口 |
| Baud Rate | select | 115200, 460800, 921600, 1000000, 2000000 |
| Data Bits | select | 5, 6, 7, 8 |
| Parity | select | none, even, odd |
| Stop Bits | select | 1, 2 |
| Flow Control | select | none, software, hardware |
| Open/Close Serial | btn-accent/btn-danger | 打开/关闭串口 |

**状态:** Serial Open/Closed badge, RX/TX bytes, Last Error

**解码器区:**
| 模式值 | 显示名 |
|--------|--------|
| `raw` | Raw (原始流) |
| `line_kv` | Line KV (键值行) |
| `json_lines` | JSON Lines |
| `octolink_binary` | OctoLink Binary |

**操作按钮:**
- Inject Demo Data / 注入演示数据
- Clear Stream Variables / 清空数据流变量
- Clear Stream + Terminal / 清空数据流和终端
- Open Full Console / 打开完整控制台

**OctoLite Generator (条件显示, octolink_binary 模式):**
- var_id (number, 0-255)
- Type: f32/u32/i32/u16/i16/u8/i8/raw/bits
- Shape: Scalar/Array/Matrix/Bit Matrix
- C Variable (text)
- Semantic Name (text)
- Unit (text)
- count/rows/cols (number, 条件显示)
- 代码预览区
- Copy C / Copy JSON / Copy All 按钮

**Stream Variables 数据流变量列表 (最多显示 8 个):**
- 每个变量: 名称, 值, Hz, Key, Shape, Type
- Semantic Name input, Unit input
- Copy 按钮, Tuning 按钮

---

### 2.4 Center 中心区域

**两种模式切换:**

#### 2.4.1 Classic Plot 经典曲线

**文件:** `src/components/plot/ClassicPlotPanel.tsx`

**标题:** "Live Plot" / "实时曲线"

**顶部按钮栏:**
| 按钮 | 样式 | 说明 |
|------|------|------|
| Start Watch | btn-accent | 开始监视 |
| Stop Watch | btn-danger | 停止监视 |
| Open Serial | btn-accent | 打开串口 (串口关闭时) |
| Clear History | btn-secondary | 清空历史 |
| Export CSV Wide | btn-secondary | 导出宽表 CSV |
| Export CSV Long | btn-secondary | 导出长表 CSV |

**工具栏控件:**
| 控件 | 类型 | 说明 |
|------|------|------|
| Time Window | number (1-300) | 时间窗口 (秒) |
| X Mode | select | Auto Fit / Rolling / Retained History |
| Auto Scale Y | checkbox | 自动 Y 轴 |
| Y Scale Mode | select | Global / Per Channel / Stacked |

**Marker & PID 工具条:**
| 按钮 | 说明 |
|------|------|
| Add Marker | 添加标记 (弹出 prompt) |
| PID Mark | PID 调参标记 |
| Cursor AB / Clear Cursor | 光标测量 (切换) |
| Freeze / Follow | 冻结/跟随 (切换) |
| PID View | 一键 PID 视图 |

**变量可见性条:** 每个变量一个 checkbox + 名称

**X/Y 缩放条:**
| 控件 | 类型 | 范围 |
|------|------|------|
| X Zoom | range slider | 0.2 - 50 |
| Y Zoom | range slider | 0.1 - 10 |

**交互提示:** "Wheel: X Zoom . Shift+Wheel: Y Zoom . Alt+Wheel: Pan . Double-click: Auto Fit"

#### 2.4.2 Dashboard Canvas 仪表盘画布

**文件:** `src/components/dashboard/DashboardCanvasPanel.tsx`

**标题:** "Dashboard Canvas" / "仪表画布"

**画布交互:**
- 拖拽 Widget 移动
- 拖拽 Widget 边角调整大小
- 框选 (Marquee Selection)
- 右键菜单 (Canvas/Widget/Selection 三种)
- 拖放 Widget 从 Palette
- 拖放 Expression 绑定到 Widget

---

### 2.5 Right Rail 右侧面板

#### 2.5.1 Widget Inspector 组件检查器

**文件:** `src/components/dashboard/WidgetInspectorPanel.tsx`

**显示:** Widget 标题 + 类型 badge

**Basic 区:**
- Title: text input

**Layout 区:**
- X, Y, W, H: number inputs

**Bindings 区:**
- 添加绑定下拉 (GDB Watch / Stream 分组)
- 每个绑定: expression text input + status badge + 删除按钮
- 新绑定: text input + "+Bind" 按钮

**类型特定设置 (8 种):**

**Live Plot 设置:**
- Window Sec, X Mode, X Zoom, Y Zoom, Y Scale Mode
- Auto Scale, Show Grid, Show Legend, Show Crosshair (checkboxes)

**Numeric Card 设置:**
- Precision, Unit, Warn Below, Warn Above, Minimum, Maximum

**Variable Writer 设置:**
- Placeholder, Button Label, Confirm Text

**Bitfield 设置:**
- Bits (8/16/32), Layout (row/grid), Cols, MSB First
- Active Color, Inactive Color (color pickers)

**Bar Array 设置:**
- Minimum, Maximum, Show Values, Precision, Bar Color

**Matrix 设置:**
- Rows, Columns, Minimum, Maximum, Color Mode, Show Values, Threshold

**Status LED 设置:**
- On Threshold, Invert, On Label, Off Label
- Active Color, Inactive Color, Blink on Stale

**Raw Text 设置:**
- Monospace, Timestamp, Max Lines, Wrap (checkboxes)

**Advanced JSON:** textarea 编辑器

**操作按钮:** Duplicate Widget | Delete Widget

#### 2.5.2 Multi-Selection Inspector 多选检查器

**文件:** `src/components/dashboard/MultiSelectionInspector.tsx`

**标题:** "{N} widgets selected"

**12 个操作按钮:**
| 按钮 | 说明 |
|------|------|
| Tidy Arrange | 规范排布 |
| Align Left / Top / Right / Bottom | 对齐 |
| Distribute H / V | 等距分布 |
| =W / =H / =Both | 统一尺寸 |
| Duplicate | 复制选中 |
| Delete | 删除选中 (danger) |

#### 2.5.3 DataSource Panel 数据源面板

**文件:** `src/components/data/DataSourcePanel.tsx`

**标题:** "Data Sources" / "数据源"

**筛选按钮:** All | GDB | Stream

**搜索框:** text input, placeholder "{sourceName}..."

**数据源列表 (每项):**
- Source Badge: "STR" 或 "GDB"
- Display Name (可点击编辑, Stream only)
- Status Badge: OK / STALE / ERR / -
- Value 显示
- Stream 元数据: expression, unit, shape
- 编辑行: Semantic Name input, Unit input
- 操作按钮: Bind | Card | Plot | Agent

#### 2.5.4 Watch Sidebar Panel 监视侧边栏

**文件:** `src/components/variables/WatchSidebarPanel.tsx`

**标题:** "Watch Variables" / "监视变量" + plotted count

**工具栏:**
| 控件 | 类型 | 说明 |
|------|------|------|
| Search | text input | 搜索变量 |
| Group Mode | select | Flat / Prefix |
| Show All | btn-secondary | 全部显示 |
| Hide All | btn-secondary | 全部隐藏 |
| Clear Values | btn-secondary | 清空数据 |

**每个 Watch 变量项:**
- Checkbox (曲线可见性)
- Expression (可拖拽)
- Copy 按钮 (SVG clipboard icon)
- Remove 按钮 (×)
- Bind 按钮 (非分组模式)
- Status Badge: OK / Stale / ERR / --
- Value 显示
- Write Control: text input + Enter 写入 + 状态指示

**分组模式 (Prefix):**
- Group Header: ▸/▾ toggle + 名称 + 数量
- Show/Hide Group 按钮

---

### 2.6 Bottom Console 底部控制台

**文件:** `src/components/console/ConsolePanel.tsx`

**可折叠头部:** ▼/▶ + "Console" 标签 (点击切换)

**4 个标签页:**
| Tab | 内容 |
|-----|------|
| GDB | GDB 日志 (带 Auto Scroll / Verbose 选项) |
| OpenOCD | OpenOCD 日志 (带 Auto Scroll / Verbose 选项) |
| Serial | 完整 SerialTerminalPanel (见下) |
| MCP | McpDebugLog 组件 |

**Console 日志行 CSS 类:**
- `log-octolink` (含 `[octolink]`)
- `log-stderr` (含 `[stderr]`)
- `log-stdout` (其他)

#### Serial Terminal 串口终端

**文件:** `src/components/serial/SerialTerminalPanel.tsx`

**头部控件:**
| 控件 | 类型 | 选项 |
|------|------|------|
| View Mode | select | Text / Hex / Mixed |
| Show Timestamp | checkbox | 时间戳 |
| Pause | checkbox | 暂停 |
| Auto Scroll | checkbox | 自动滚动 |
| Clear | btn | 清空 |
| Copy | btn | 复制 |
| Save File | btn | 保存 |

**底部发送区:**
| 控件 | 类型 | 说明 |
|------|------|------|
| TX Mode | select | Text / Hex |
| Newline | select | No NL / LF / CRLF |
| TX Input | text | Placeholder: "TX..." |
| Send | btn-accent | 发送 (Enter 快捷) |

**每行显示:** Direction Badge (RX/TX/SYS) + Timestamp + 内容

---

### 2.7 Modals 弹窗对话框

#### 2.7.1 Settings 设置

**文件:** `src/components/settings/SettingsModal.tsx`

**3 个侧边栏标签:** General | Toolchain | OpenOCD

**General 通用:**
| 控件 | 类型 | 选项 |
|------|------|------|
| Language | select | 中文 / English |
| Appearance | select | Light / Dark |
| Device Profile | select | 4 个预设 |
| Max Retained Points | number (1000-200000) | 图表最大点数 |

**Toolchain 工具链:**
| 控件 | 类型 | Placeholder |
|------|------|-------------|
| ARM Toolchain Bin Dir | text + Browse | `C:\arm-gnu-toolchain\bin` |
| GDB Executable Path | text + Browse | `arm-none-eabi-gdb` |

**OpenOCD:**
| 控件 | 类型 |
|------|------|
| OpenOCD Executable Path | text + Browse |
| OpenOCD Scripts Dir | text + Browse |
| OpenOCD CFG File | text + Browse |
| Extra Commands | textarea (rows 3) |
| Disable TCL/Telnet | checkbox |

#### 2.7.2 DevTools 开发者工具

**文件:** `src/components/devtools/DevToolsModal.tsx`

**Eval 区:**
- Expression input: text, placeholder "uwTick"
- Eval / CPUID / Bytes / mdw 按钮

**MI Command 区:**
- MI Command input: text, placeholder "MI command..."
- Send 按钮

**状态显示:** Backend 版本, Toolchain 表格, Eval 结果卡片

#### 2.7.3 Symbol Browser 符号浏览器

**文件:** `src/components/symbols/SymbolBrowserModal.tsx`

**控件:**
- Search input: text, placeholder "Search symbols"
- Include Functions checkbox
- Type Filter select: Variables / Functions / All
- Reload Symbols 按钮

**表格列:** Symbol | Address | Size | Section | GDB Type | Add Type | Actions

**每行操作:** Resolve Type | Add to Watch / Add Raw

#### 2.7.4 Variable Picker 变量选择器

**文件:** `src/components/variables/VariablePickerModal.tsx`

**三栏布局 (可调大小):**

**左栏 - Source File 文件树:**
- Project Root 显示
- All Files 按钮
- 文件树 (可展开/折叠目录)

**中栏 - Variable Tree 变量树:**
- Search input
- Filter count 显示
- All Variables 按钮 (重置筛选)
- 变量树 (可展开/折叠, 双击添加)
- Footer: 提示 + 缓存统计 + Rebuild 按钮

**右栏 - Detail 详情:**
- Expression, Type, Source File, Source Path, Drawable, Expandable, Value Type Hint
- Raw Declaration (可展开)
- 操作按钮: Expand/Collapse | Add Variable | Copy Expression | Bind to Widget
- Batch Add Drawable Children
- Recent Added Expressions chips

**Header 控件:**
- ELF Path 显示
- Symbol Load Source Badge (Cache/Offline GDB/NM/Runtime/Error)
- Provider Mode select: Merged (GDB+NM) / GDB Only / NM Only
- Load from ELF / Reload Variables 按钮

#### 2.7.5 Command Palette 命令面板

**文件:** `src/components/command/CommandPaletteModal.tsx`

**快捷键:** Ctrl+K / Ctrl+Shift+P

**搜索框:** text input, placeholder "Type a command or feature name"

**命令项显示:** Icon + Title + Subtitle + Shortcut + Group Tag

**分组图标:**
| Group | Icon |
|-------|------|
| Device | ◉ |
| Watch | ◇ |
| Variables | ⧉ |
| Plot | ⌁ |
| Profile | ◆ |
| Tools | ⚙ |

**键盘导航:** ↑↓ 选择 | Enter 执行 | Esc 关闭

#### 2.7.6 Debug Snapshot 调试快照

**文件:** `src/components/debug/DebugSnapshotModal.tsx`

**4 个标签:** JSON | Agent Prompt | Errors | Watch Variables

**按钮:** Copy JSON | Save JSON | Copy Agent Prompt

#### 2.7.7 Agent Bridge Modal

**文件:** `src/components/agent/AgentBridgeModal.tsx`

**Snapshot 区:** Enable checkbox, Path input, Interval number, Write Once / Copy JSON / Copy Agent Prompt 按钮

**MCP 区:** Port number, Start/Stop/Refresh 按钮, Proxy/Smoke 命令 + Copy 按钮

#### 2.7.8 Claude Project Setup

**文件:** `src/components/claude/ClaudeProjectSetupModal.tsx`

**控件:** Project Path text + Browse, Install Skill checkbox, Configure Project 按钮

#### 2.7.9 Workspace Rename 工作区重命名

**文件:** `src/components/workspace/WorkspaceRenameModal.tsx`

**控件:** Workspace Name text input, Cancel | Rename 按钮

#### 2.7.10 Dashboard Context Menu 右键菜单

**文件:** `src/components/dashboard/DashboardContextMenu.tsx`

**Widget 右键:** Open Inspector | Duplicate | Copy JSON | ── | Delete

**Selection 右键 (多选):** Tidy Arrange | Align Left/Top | Equalize Size | Distribute H | ── | Duplicate | Delete All

**Canvas 右键:** Select All | Tidy All | Clear Selection

---

## 3. 窗口 2: Agent Debug Inspector

**文件:** `src/inspector/InspectorApp.tsx` (1264 行)

### Title Bar 标题栏

**文件:** `src/inspector/InspectorTitleBar.tsx`

| 元素 | 内容 |
|------|------|
| Icon | `/icon.png` |
| Title | "OctoLink Agent 调试窗口" / "OctoLink Agent Debug Inspector" |
| Language Toggle | "EN" / "ZH" 按钮 |
| Theme Toggle | "浅"/"L" 或 "深"/"D" 按钮 |
| Minimize | "-" 按钮 |
| Maximize | "□" 按钮 |
| Close | "×" 按钮 |

### Debug Controls 调试控制栏

7 个调试按钮:
| 图标 | 中文 | English | Tone |
|------|------|---------|------|
| ▶ | 继续 | Continue | primary |
| ⏸ | 中断 | Interrupt | warning |
| ↻ | 复位暂停 | Reset Halt | danger |
| ↘ | 步入 | Step Into | default |
| ↷ | 步过 | Step Over | default |
| ↗ | 步出 | Step Out | default |
| ⟳ | 刷新 | Refresh | default |

### Left Panel 左侧面板 (4 tabs)

| Tab | 中文 | English | 内容 |
|-----|------|---------|------|
| target | 目标状态 | Target Status | GDB/Target 状态行 (8 行) |
| breakpoints | 断点 | Breakpoints | 断点列表 (#id, type, dot, delete) |
| variables | 变量监视 | Variable Watch | 表达式输入 + Read/Write + 变量表 |
| files | 文件树 | File Tree | 源码文件树 (📁 目录 + 📄 文件) |

### Center Panel 中间面板

**Source Root Bar:**
- Label: "源码根目录:" / "Source Root:"
- Text input: placeholder "Select or type project source directory..."
- Clear 按钮 (条件显示)

**CodeReadPanel 代码阅读器:**
- 文件路径 + 行号显示
- Soft Wrap 切换按钮 (↩)
- Search Bar (Ctrl+F 打开): input + match count + close
- 代码区: 行号 + 断点点击 + C 语法高亮 + 搜索高亮

**语法高亮 CSS 类:** syn-keyword, syn-type, syn-string, syn-number, syn-comment, syn-preproc, syn-operator, syn-bracket, syn-ident

### Right Panel 右侧面板 (7 tabs)

| Tab | 内容 |
|-----|------|
| Timeline | Agent 调试时间线 (15 种事件类型, 过滤下拉) |
| Stack | Call Stack (Refresh + pre 文本) |
| Registers | Registers (Refresh + pre 文本) |
| Locals | Locals (Refresh + pre 文本) |
| Disassembly | 反汇编 (Refresh + pre 文本) |
| Console | GDB MI 命令输入 + Run + 输出 |
| Report | Session Report (Copy Markdown + textarea) |

### Status Bar 状态栏

**文件:** `src/inspector/InspectorStatusBar.tsx`

| Chip | 内容 |
|------|------|
| MCP Status | Running/Stopped + port |
| GDB Status | Connected/Disconnected |
| Target State | Running/Stopped/Idle |
| Stopped Summary | function:line . stopReason |
| Fetch Error | ⚠ error |

**Auto-Refresh:** checkbox + interval select (1s/2s/5s/10s) + Refresh 按钮

---

## 4. 窗口 3: OctoPet 桌面宠物

**文件:** `src/pet/OctoPetApp.tsx` (484 行)

**无传统 UI 控件** — 单个可拖拽的动画角色。

**12 种心情状态:**
| 心情 | 触发条件 | 默认标签 |
|------|---------|---------|
| wandering | 空闲 | "wandering" / "scratching head" / "waiting for work" / "desk patrol" |
| debugging | 目标状态变化 | "debugging" |
| breakpoint | 断点命中 | "breakpoint hit" |
| error | GDB 错误 | "error" |
| writing | 变量写入 | "writing variable" |
| receiving | 串口数据 | "reading stream" / "logging samples" / "decoding frames" / "turning pages" |
| mcp | MCP 活动 | "bridge ready" |
| stepping | 单步命令 | "step over" |
| resetting | 复位命令 | "reset target" |
| reading | 变量读取 | "reading memory" |
| serial | 串口活动 | "reading stream" |
| dragging | 拖拽中 | "following cursor" |

**视觉元素:** 阴影 + 像素身体 + 眼睛 + 状态标记 + 服装层 (16 种道具) + 4 条触手 + 火花粒子 + 标签

---

## 5. 全局键盘快捷键

| 快捷键 | 操作 | 位置 |
|--------|------|------|
| Ctrl+S | 保存工作区 | TopBar File |
| Ctrl+Shift+S | 另存为 | TopBar File |
| Ctrl+K | 命令面板 | TopBar Tools |
| Ctrl+Shift+P | 命令面板 | Command Palette |
| Ctrl+1 | Device 标签 | LeftTabRail |
| Ctrl+2 | Variables 标签 | LeftTabRail |
| Ctrl+3 | Watch 标签 | LeftTabRail |
| Ctrl+4 | Widgets 标签 | LeftTabRail |
| Ctrl+5 | Stream 标签 | LeftTabRail |
| Ctrl+6 | Agent 标签 | LeftTabRail |
| Enter | 发送串口数据 | Serial TX Input |
| Enter | 添加监视 | Watch Input |
| Enter | 写入变量 | Watch Write Input |
| Enter | 执行命令 | Inspector Console |
| Enter | 求值/写入 | Inspector Variable |
| Ctrl+F | 搜索代码 | Inspector CodeReadPanel |
| Enter | 下一个匹配 | Inspector Search |
| Shift+Enter | 上一个匹配 | Inspector Search |
| Escape | 关闭搜索/弹窗 | 多处 |
| ↑↓ | 导航命令 | Command Palette |
| Wheel | X 缩放 (×1.15) | Plot Canvas |
| Shift+Wheel | Y 缩放 | Plot Canvas |
| Alt+Wheel | X 平移 | Plot Canvas |
| Double-click | 自动适配 | Plot Canvas |
| Ctrl+Click | 多选 Widget | Dashboard Canvas |

---

## 6. Widget 类型清单

| 类型 | 图标 | 默认尺寸 | 绑定数 | 关键设置 |
|------|------|---------|--------|---------|
| live_plot | 📈 | 8×8 | 多 | windowSec, xMode, yZoom, yScaleMode, autoScale, showGrid/Legend/Crosshair |
| numeric_card | 🔢 | 3×3 | 1 | precision, unit, warnBelow/Above, min/max |
| bitfield | 🔲 | 4×4 | 1 | bits(8/16/32), layout(row/grid), cols, msbFirst, activeColor, inactiveColor |
| bar_array | 📊 | 4×5 | 多 | min, max, showValues, precision, barColor |
| matrix | 🧊 | 5×6 | 1 | rows, cols, min, max, colorMode, showValues, threshold |
| status_led | 💡 | 3×3 | 1 | onThreshold, invert, onLabel, offLabel, activeColor, inactiveColor, blinkOnStale |
| variable_writer | ✍ | 4×4 | 1 | placeholder, buttonLabel, confirmText |
| raw_text | 📝 | 4×4 | 多 | monospace, timestamp, maxLines, wrap |

---

## 7. i18n 键值统计

**总计: 522 个键值对**

| 功能区域 | 键数 |
|---------|------|
| Connection / OpenOCD / GDB | ~40 |
| Watch Variables / Plot | ~50 |
| Profile / Workspace 管理 | ~30 |
| Dashboard / Canvas | ~30 |
| Widget 类型与设置 | ~70 |
| Symbol Browser / Variables | ~30 |
| Serial / Stream | ~55 |
| Command Palette / UI chrome | ~20 |
| Agent Bridge / MCP / Claude | ~25 |
| Layout / Alignment | ~20 |
| 其他 (theme, sessions 等) | ~50 |

**模板占位符键:** `showingCount` ({0}, {1}), `addedNVariables` ({n})

---

*文档生成时间: 2026-06-20 | 基于 OctoLink v0.1.6+1 源码分析*
