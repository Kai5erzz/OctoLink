# OctoLab 系统辨识验收说明

## 1. 产品边界

OctoLab 只负责系统辨识，不负责控制器设计或调参。一次完整流程只有四步：

1. 取得带输入、输出和时间轴的训练 Run。
2. 取得独立的验证 Run，验证数据不得参与拟合。
3. 从训练数据辨识 FOPDT 传递函数：`G(s) = K·e^(-Ls)/(τs+1)`。
4. 用验证数据计算 NRMSE、R²，并对比实测输出与模型预测。

机构画布仅把“实测输出 vs 模型预测”映射为直观运动，不参与辨识计算。

## 2. 明确不包含

- 不计算 PID、PI、LQR 或其他控制器参数。
- 不生成 Baseline/Tuned 对比、IAE 或闭环响应文件。
- 不通过串口、GDB、OpenOCD、MCU 或执行器写入参数。
- 不把模型拟合通过描述为控制器稳定性、硬件安全或真实闭环已经验证。

真实串口仅旁路采集并封存证据。串口导入报告必须保持
`import.hardwareClosedLoopTested=false`。

## 3. 报告合同

新报告使用 `octolab.report/v2`，必须包含：

- `identification.gain`
- `identification.tauSeconds`
- `identification.delaySeconds`
- `identification.training.nrmse` 与 `r2`
- `identification.validation.nrmse` 与 `r2`
- `preview.independentValidation`，其中每点包含时间、输入、实测值和预测值
- 训练、验证 Run Bundle 以及 `report.json`、`report.md`

报告不得包含 `tuning`、`validation.closedLoop`、`closedLoopBaseline` 或
`closedLoopTuned`。

## 4. 数据与证据

训练和验证必须是两份独立 Run Bundle。导入时校验 manifest、角色、样本顺序、
时间轴和 SHA-256；缺帧、CRC 错误、乱序、样本不足或证据被编辑时应拒绝导入。

普通 CSV 可以离线回放和映射机构，但当前版本不能直接作为受校验的辨识 Run。

## 5. 自动验收

Python 回归覆盖固定种子辨识精度、独立验证、12 场景辨识鲁棒性、报告结构、
不可覆盖运行目录、虚拟/物理串口证据导入以及损坏证据拒绝。验收必须确认：

- 固定种子的增益和时间常数相对误差小于 15%；
- 纯延迟误差不超过 2 个采样点；
- 独立验证 NRMSE 小于 0.20，R² 不低于 0.90；
- 12 个辨识场景全部通过；
- 报告与产物中不存在调参或闭环结果。

前端验收还需确认左侧栏只出现数据、机构、映射和系统辨识入口，模型视图只显示
实测与预测，1280 px 宽度下无横向溢出，且浏览器控制台没有错误。
