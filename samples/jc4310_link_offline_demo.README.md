# JC4310 Link 离线回放样本

本目录中的 `jc4310_link_offline_demo.csv` 是从一份真实串口宽表记录中截取并重采样得到的离线样本。它用于验证 OctoLink/OctoLab 的离线 CSV 可视化和回放；所有数值都来自原始记录，没有生成或补造测量值。

## 来源与处理

- 原始文件：`C:\Users\85095\Downloads\KNexus MSPM0 Chassis Tuning_wide_2026-08-01T00-24-26.csv`
- 原始文件 SHA-256：`a2e36c20df24607a9c6fe7b5181523b1e9bd148fb94937019a9300f62634aeaa`
- 源时间窗口：`17.80–25.06 s`（含端点）
- 输出时间轴：相对窗口起点的 `0.00–7.26 s`
- 采样网格：`20 ms`
- 输出样本数：`364`

处理口径与 `C:\Users\85095\Downloads\JC4310_identification_results\identify_jc4310.py` 中的 `extract_segment()` 一致：先保留窗口内记录，丢弃缺少 `relative_time_s`、`var_1215`、`var_1271` 或 `var_1272` 的非同步行，再按时间排序、去重并建立 20 ms 网格。各信号只使用有限的已记录样本做一维线性插值；按既有 `numpy.interp` 边界行为，网格两端超出有限样本支撑的查询点采用最近端点记录值。没有加入噪声、模型预测或任何生成/模拟的测量值。

## 列映射

| 输出列 | 源变量 | 单位 | 含义 |
| --- | ---: | --- | --- |
| `time_s` | `relative_time_s - 17.80` | s | 相对时间 |
| `encoder_position_deg` | `var_1271` | deg | JC4310 编码器角度 |
| `encoder_velocity_dps` | `var_1272` | deg/s | JC4310 编码器角速度 |
| `rate_target_dps` | `var_1277` | deg/s | 串级目标角速度 |
| `command_torque_nm` | `var_1215` | N·m | 最终传向 `JC_SetTorque` 的力矩命令 |
| `torque_limit_nm` | `var_1279` | N·m | 当前驱动/制动力矩上限 |
| `upper_limit` | `var_1220` | bool (0/1) | 上限位标志 |
| `lower_limit` | `var_1221` | bool (0/1) | 下限位标志 |
| `limit_blocked` | `var_1222` | bool (0/1) | 限位阻断标志 |

所有数值保留原工程单位；没有应用 Run Bundle 中的 `/100` 或 `/0.5` 归一化。

## 证据边界

`var_1215` 是固件中调用 `JC_SetTorque` 前保存的最终力矩命令，不是独立测得的轴力矩或电流。`var_1216` 只表示运动补偿分支状态，并不等同于整机电机使能，因此未放入本次要求的输出列。

该样本只可作为离线可视化和回放材料。它不是带 manifest、训练/验证角色和 SHA-256 清单的完整 Run Bundle，不能直接进入证据化辨识流程，也不能作为真实硬件闭环测试通过的证据。原始 CSV 未被修改。
