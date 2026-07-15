# ELF / GDB 变量解析与 MCP 检查

OctoLink 将“发现变量”和“读取/展开变量”分成两条链路，避免用一套文本正则承担所有工作。

## 变量发现

优先级如下：

1. 直接读取 ELF DWARF，建立全局变量、命名空间变量、类静态成员、文件静态变量和固定地址函数静态变量索引。
2. 合并 GDB `info variables` 结果，保留 GDB 能提供的声明和源文件信息。
3. 使用 NM 补充缺少 DWARF 的导出数据符号。

DWARF 索引会解析 `DW_AT_specification` 和 `DW_AT_abstract_origin`，因此 GCC 将“命名空间内声明”和“编译单元根部定义”拆开时，最终表达式仍能保持为 `namespace::variable`。自动局部变量不会进入根变量列表。

索引按 ELF 规范化路径、文件长度、修改时间和筛选选项缓存，最多保留 4 份结果。ELF 更新后缓存自动失效。损坏的单个编译单元会记录在 `skippedUnitCount` 中，其余单元继续解析。

在线 GDB 的 `info variables` 与 DWARF 索引相互独立：即使 GDB 查询超时或返回错误，只要当前 ELF 可读，变量选择器仍会返回 DWARF 候选，而不是丢弃整次解析结果。

## 变量展开

目标停止且 GDB 正常运行时，OctoLink 优先使用 GDB/MI variable object：

- `-var-create` 创建临时变量对象；
- `-var-list-children --all-values` 获取结构化子节点和当前值；
- `-var-info-path-expression` 获取可再次求值的标准表达式；
- `-var-delete` 始终清理临时变量对象。

C++ 的 `public` / `protected` / `private` 层和匿名 struct/union 会透明展开，数组索引、指针成员和 pretty-printer 子节点保留准确表达式。在线 MI 失败时才回退到 `whatis` / `ptype` 静态类型解析。

## Agent MCP 工作流

推荐顺序：

1. `debug_get_session_state`
2. `debug_list_variables({ "query": "yaw" })`
3. 目标运行时选择 telemetry，或调用一次 `target_interrupt`
4. `debug_inspect_variable({ "expression": "gimbal::yaw_state" })`
5. 使用返回子节点的 `expression` 继续逐层检查

`debug_list_variables` 只读 ELF，不访问 MCU。`debug_inspect_variable` 只在目标已经停止时读取，不会自动 halt、resume 或写变量。需要实时连续数据时应使用 `telemetry_find_series` 和 `telemetry_get_history`，不要循环读取 GDB 单点值。

## 构建建议

- 固件使用 `-g` 或 `-g3` 生成完整 DWARF。
- 发布优化会使部分自动局部变量被优化掉；根变量和固定地址静态变量仍可被索引。
- 变量候选存在但无法读取时，先确认目标已停止、当前 ELF 与已烧录固件一致、表达式在当前 GDB 会话中可见。
- OpenOCD/GDB 连接异常时先调用 `debug_get_session_state` 或 `gdb_health_check`，不要连续并发发送原始 MI 命令。

## 参考

- [LinkScope](https://github.com/Skythinker616/LinkScope)
- [cortex-debug](https://github.com/Marus/cortex-debug)
- [GDB/MI Variable Objects](https://sourceware.org/gdb/current/onlinedocs/gdb.html/GDB_002fMI-Variable-Objects.html)
- [OpenOCD Server Configuration](https://openocd.org/doc/html/Server-Configuration.html)
