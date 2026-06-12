from __future__ import annotations

from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "docs" / "manual-assets"
OUT = ROOT / "docs" / "OctoLink_User_Manual_CN.docx"

ACCENT = "E07A00"
ACCENT_DARK = "9A4F00"
INK = "2A2520"
MUTED = "756B5D"
FILL = "FFF4E3"
FILL_LIGHT = "FFF9F1"
BORDER = "E8D7BC"
GREEN = "23803D"
RED = "B42318"


def set_cell_shading(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_border(cell, color: str = BORDER, size: str = "8") -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in("w:tcBorders")
    if borders is None:
        borders = OxmlElement("w:tcBorders")
        tc_pr.append(borders)
    for edge in ("top", "left", "bottom", "right"):
        tag = f"w:{edge}"
        element = borders.find(qn(tag))
        if element is None:
            element = OxmlElement(tag)
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def set_cell_margins(cell, top=90, start=120, bottom=90, end=120):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for m, v in {"top": top, "start": start, "bottom": bottom, "end": end}.items():
        node = tc_mar.find(qn(f"w:{m}"))
        if node is None:
            node = OxmlElement(f"w:{m}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(v))
        node.set(qn("w:type"), "dxa")


def set_run_font(run, name="Microsoft YaHei", size=None, color=None, bold=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if color is not None:
        run.font.color.rgb = RGBColor.from_string(color)
    if bold is not None:
        run.bold = bold


def add_run(paragraph, text, *, bold=False, color=INK, size=None):
    run = paragraph.add_run(text)
    set_run_font(run, size=size, color=color, bold=bold)
    return run


def set_para_font(paragraph, size=10.5, color=INK, bold=False):
    for run in paragraph.runs:
        set_run_font(run, size=size, color=color, bold=bold)


def add_body(doc, text, *, after=6, before=0):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.line_spacing = 1.22
    add_run(p, text, size=10.5)
    return p


def add_h1(doc, text):
    p = doc.add_paragraph()
    p.style = doc.styles["Heading 1"]
    p.paragraph_format.space_before = Pt(18)
    p.paragraph_format.space_after = Pt(8)
    add_run(p, text, bold=True, color=ACCENT_DARK, size=17)
    return p


def add_h2(doc, text):
    p = doc.add_paragraph()
    p.style = doc.styles["Heading 2"]
    p.paragraph_format.space_before = Pt(12)
    p.paragraph_format.space_after = Pt(6)
    add_run(p, text, bold=True, color=ACCENT, size=13.5)
    return p


def add_h3(doc, text):
    p = doc.add_paragraph()
    p.style = doc.styles["Heading 3"]
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(4)
    add_run(p, text, bold=True, color=INK, size=11.5)
    return p


def add_bullets(doc, items):
    for item in items:
        p = doc.add_paragraph(style="List Bullet")
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(0.55)
        p.paragraph_format.first_line_indent = Cm(-0.25)
        add_run(p, item, size=10.2)


def add_numbered(doc, items):
    for item in items:
        p = doc.add_paragraph(style="List Number")
        p.paragraph_format.space_after = Pt(3)
        add_run(p, item, size=10.2)


def add_callout(doc, title, body, fill=FILL):
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Inches(6.25)
    cell = table.cell(0, 0)
    cell.width = Inches(6.25)
    set_cell_shading(cell, fill)
    set_cell_border(cell, "E7C28C")
    set_cell_margins(cell, top=150, bottom=150, start=180, end=180)
    p = cell.paragraphs[0]
    add_run(p, title, bold=True, color=ACCENT_DARK, size=10.5)
    p.paragraph_format.space_after = Pt(3)
    p2 = cell.add_paragraph()
    p2.paragraph_format.line_spacing = 1.18
    add_run(p2, body, color=INK, size=9.8)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def add_kv_table(doc, rows, widths=(1.65, 4.65), header=None):
    table = doc.add_table(rows=0, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    for i, w in enumerate(widths):
        table.columns[i].width = Inches(w)
    if header:
        row = table.add_row()
        row.cells[0].merge(row.cells[1])
        c = row.cells[0]
        set_cell_shading(c, FILL)
        set_cell_border(c)
        set_cell_margins(c)
        p = c.paragraphs[0]
        add_run(p, header, bold=True, color=ACCENT_DARK, size=10.2)
    for k, v in rows:
        row = table.add_row()
        for idx, text in enumerate((k, v)):
            cell = row.cells[idx]
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            cell.width = Inches(widths[idx])
            set_cell_border(cell)
            set_cell_margins(cell)
            if idx == 0:
                set_cell_shading(cell, FILL_LIGHT)
            p = cell.paragraphs[0]
            add_run(p, text, bold=(idx == 0), color=INK if idx else ACCENT_DARK, size=9.5)
    doc.add_paragraph().paragraph_format.space_after = Pt(4)
    return table


def add_feature_table(doc, rows):
    table = doc.add_table(rows=1, cols=3)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    widths = [1.45, 2.35, 2.45]
    for i, w in enumerate(widths):
        table.columns[i].width = Inches(w)
    headers = ["模块", "能做什么", "典型场景"]
    for i, h in enumerate(headers):
        cell = table.rows[0].cells[i]
        set_cell_shading(cell, FILL)
        set_cell_border(cell)
        set_cell_margins(cell)
        add_run(cell.paragraphs[0], h, bold=True, color=ACCENT_DARK, size=9.5)
    for row_data in rows:
        row = table.add_row()
        for i, text in enumerate(row_data):
            cell = row.cells[i]
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            cell.width = Inches(widths[i])
            set_cell_border(cell)
            set_cell_margins(cell, top=90, bottom=90, start=110, end=110)
            p = cell.paragraphs[0]
            add_run(p, text, bold=(i == 0), color=INK, size=9.0)
    doc.add_paragraph().paragraph_format.space_after = Pt(4)
    return table


def add_picture(doc, filename, caption, width=6.25):
    path = ASSETS / filename
    if not path.exists():
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run()
    run.add_picture(str(path), width=Inches(width))
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_after = Pt(8)
    add_run(cap, caption, color=MUTED, size=8.5)


def add_code(doc, text):
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Inches(6.25)
    cell = table.cell(0, 0)
    cell.width = Inches(6.25)
    set_cell_shading(cell, "F7F2EA")
    set_cell_border(cell, "E2D5C3")
    set_cell_margins(cell, top=120, bottom=120, start=140, end=140)
    p = cell.paragraphs[0]
    for idx, line in enumerate(text.splitlines()):
        if idx:
            p.add_run().add_break()
        r = p.add_run(line)
        set_run_font(r, name="Consolas", size=8.8, color="4A4035")
    doc.add_paragraph().paragraph_format.space_after = Pt(4)


def configure_doc(doc: Document):
    section = doc.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(0.78)
    section.bottom_margin = Inches(0.72)
    section.left_margin = Inches(0.82)
    section.right_margin = Inches(0.82)
    section.header_distance = Inches(0.35)
    section.footer_distance = Inches(0.35)

    for style_name in ["Normal", "List Bullet", "List Number"]:
        style = doc.styles[style_name]
        style.font.name = "Microsoft YaHei"
        style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        style.font.size = Pt(10.5)
        style.font.color.rgb = RGBColor.from_string(INK)
        style.paragraph_format.space_after = Pt(6)
        style.paragraph_format.line_spacing = 1.2

    for style_name in ["Heading 1", "Heading 2", "Heading 3"]:
        style = doc.styles[style_name]
        style.font.name = "Microsoft YaHei"
        style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        style.font.color.rgb = RGBColor.from_string(ACCENT_DARK)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_run(footer, "OctoLink 用户使用手册 | Embedded Debugging Bridge", color=MUTED, size=8.5)


def cover(doc):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(56)
    add_run(p, "OctoLink", bold=True, color=ACCENT, size=34)
    p2 = doc.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_run(p2, "嵌入式调试与 Agent 桥接使用手册", bold=True, color=INK, size=19)
    p3 = doc.add_paragraph()
    p3.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p3.paragraph_format.space_after = Pt(24)
    add_run(p3, "面向新同事的完整操作指南 | OpenOCD · GDB · 串口 · 画布 · MCP", color=MUTED, size=10.5)
    add_picture(doc, "hq-01-main-dashboard.png", "OctoLink 主工作台：设备调试、变量监视、画布和 Agent Bridge 集成在一个界面中。", width=6.4)
    add_callout(
        doc,
        "这份手册适合谁",
        "适合第一次使用 OctoLink 的嵌入式同事，也适合需要把 Claude / Agent 接入硬件调试流程的开发者。建议先按“10 分钟上手流程”跑通，再按功能章节深入。",
        fill="FFF0D9",
    )
    doc.add_page_break()


def contents(doc):
    add_h1(doc, "目录式导航")
    add_kv_table(doc, [
        ("第 1 部分", "认识 OctoLink：它解决什么问题、主界面怎么分区。"),
        ("第 2 部分", "首次使用：安装、打开工作区、配置 ELF / OpenOCD / GDB。"),
        ("第 3 部分", "手动调试：变量选择、监视、写变量、曲线图、仪表画布。"),
        ("第 4 部分", "串口与数据流：Console、OctoLink Binary / OctoLite、CSV 导出。"),
        ("第 5 部分", "Agent Bridge：MCP、Claude 项目配置、Agent 调试窗口。"),
        ("第 6 部分", "排障与最佳实践：常见问题、硬件安全、同事交接清单。"),
    ], header="推荐阅读顺序")
    add_body(doc, "如果只是临时看变量：读第 2、3 部分即可。如果要让 Agent 参与调试：重点读第 5 部分。如果要实车调参：重点读变量监视、数据流和历史采样章节。")
    doc.add_page_break()


def overview(doc):
    add_h1(doc, "1. OctoLink 是什么")
    add_body(doc, "OctoLink 是一个面向嵌入式调试的桌面工具，也是一座连接硬件目标与 AI Agent 的桥。它把 OpenOCD、GDB、串口终端、变量监视、实时曲线、仪表画布和 MCP Agent 接口整合到同一个应用里。")
    add_feature_table(doc, [
        ("OpenOCD/GDB", "启动调试器、连接目标、复位、运行、中断、单步、读写变量。", "STM32 / MSPM0 等目标板调试。"),
        ("变量与符号", "从 ELF 读取符号，展开结构体、数组、指针，添加到监视列表。", "快速找到 `imu.roll`、`uwTick`、控制器状态等变量。"),
        ("监视与曲线", "周期读取 GDB 变量或串口流变量，绘制实时曲线，支持缩放和游标。", "调 PID、看传感器趋势、定位异常跳变。"),
        ("仪表画布", "拖拽数值卡、LED、矩阵、位域、曲线等组件，组成调试面板。", "把常用状态做成项目专属仪表盘。"),
        ("串口/数据流", "打开串口、收发文本/十六进制、解析 key-value、JSON Lines、OctoLink Binary/OctoLite。", "不依赖 GDB 的高速遥测。"),
        ("Agent Bridge", "内置 MCP 服务，Claude 等 Agent 可以调用 OctoLink 工具读写变量、打断点、采样数据。", "让 Agent 真正参与硬件调试。"),
    ])
    add_picture(doc, "hq-01-main-dashboard.png", "图 1：主工作台总览。左侧是功能导航，中间是仪表画布，右侧是数据源与监视变量，下方是 Console。", width=6.35)

    add_h2(doc, "主界面区域")
    add_kv_table(doc, [
        ("顶部菜单", "文件、视图、选择变量、工具、设置。用于工作区管理、配置入口、打开调试辅助窗口。"),
        ("左侧栏", "按功能切换：设备/变量/监视/画布/串口/Agent Bridge 等。"),
        ("中心画布", "放置和编辑仪表组件，也可作为实时曲线与调试面板工作区。"),
        ("右侧栏", "数据源、GDB 变量、串口流变量、监视列表和绑定操作。"),
        ("底部 Console", "GDB、OpenOCD、Serial、MCP 日志集中显示，避免日志刷屏拖慢主界面。"),
    ])


def quickstart(doc):
    add_h1(doc, "2. 10 分钟上手流程")
    add_callout(doc, "目标", "让一个新同事完成：打开工作区 -> 配好 OpenOCD/GDB/ELF -> 添加变量 -> 开始监视 -> 打开 Agent Bridge。")
    add_numbered(doc, [
        "启动 OctoLink。开发模式可用 `pnpm tauri dev`；发布版直接双击安装后的 OctoLink。",
        "从顶部“文件”菜单新建或打开工作区。建议每个硬件项目单独保存一个工作区。",
        "进入设置或左侧设备配置页，选择目标芯片、调试器、OpenOCD 配置和 ELF 文件。",
        "启动 OpenOCD，确认状态变为 Running；再启动或连接 GDB。",
        "在顶部输入框或变量选择窗口中添加 `uwTick` 等基础变量，点击“开始监视”。",
        "把变量绑定到曲线或画布组件，观察实时数据。",
        "如果需要 Agent 调试，打开 Agent Bridge，启动 MCP，并给项目一键配置 Claude。",
    ])
    add_picture(doc, "hq-05-file-menu.png", "图 2：文件菜单。工作区建议及时保存，便于恢复调试环境和布局。", width=4.6)
    add_picture(doc, "hq-07-settings-dialog.png", "图 3：设置窗口。语言、主题、设备和 OpenOCD 等配置集中在这里。", width=6.2)

    add_h2(doc, "工作区建议")
    add_bullets(doc, [
        "一个工作区对应一个目标项目或一套硬件连接。",
        "保存内容通常包括 ELF 路径、调试配置、串口参数、画布布局、监视变量和界面布局。",
        "换电脑或发给同事前，确认路径是否仍然有效，尤其是 OpenOCD、工具链、ELF 和项目源码路径。",
        "如果最近打开的工作区路径失效，用“另存为”重新保存一份干净工作区。",
    ])


def device_debug(doc):
    add_h1(doc, "3. OpenOCD、GDB 与目标控制")
    add_body(doc, "OctoLink 的手动调试能力建立在 OpenOCD + GDB 上。OpenOCD 负责连接调试器和目标芯片，GDB 负责符号、变量、断点和执行控制。")
    add_h2(doc, "推荐配置顺序")
    add_numbered(doc, [
        "选择 ELF 文件。ELF 必须包含调试符号，否则变量树和源码定位能力会明显下降。",
        "选择 OpenOCD 调试器配置，例如 CMSIS-DAP、ST-Link、J-Link。",
        "选择目标芯片配置，例如 STM32H7、STM32F4、MSPM0 等。新版 OctoLink 会从 OpenOCD cfg 文件中生成可选项。",
        "检查命令预览，确认没有还在使用错误的默认 cfg。",
        "启动 OpenOCD；目标识别成功后再启动 GDB。",
    ])
    add_kv_table(doc, [
        ("继续运行", "让目标从停止状态恢复运行。执行前确认电机、功率器件、机械结构处于安全状态。"),
        ("中断", "向 GDB/目标发送 halt。常用于写变量、读复杂内存、进入单步调试。"),
        ("复位暂停", "复位 MCU 并停住，适合调初始化过程或 GDB 卡住后的恢复。"),
        ("复位运行", "复位后直接运行，适合重新开始一次测试。"),
        ("步入/步过/步出", "IDE 风格单步。步入进入函数，步过跳过函数内部，步出运行到当前函数返回。"),
    ], header="目标控制按钮")
    add_callout(doc, "安全提醒", "会改变目标状态的动作，例如继续运行、复位、写变量、串口写入，都应先确认硬件安全。实车、功率板或机械运动场景下尤其要谨慎。", fill="FFF1F0")


def variables(doc):
    add_h1(doc, "4. 变量选择、监视与写入")
    add_body(doc, "OctoLink 支持两类变量来源：GDB 变量来自 ELF/GDB，串口流变量来自串口协议解码。二者都可以绑定到画布和曲线，但只有 GDB 变量可以通过 GDB 写回目标。")
    add_h2(doc, "添加变量")
    add_numbered(doc, [
        "在顶部输入框直接输入表达式，例如 `uwTick`、`imu_data.roll`、`motor[0].speed`。",
        "选择数据类型，通常保持 `auto` 即可；如果自动识别不准，可手动选 `float`、`u32`、`i16` 等。",
        "点击“添加变量”。变量会出现在右侧监视列表。",
        "需要浏览 ELF 符号时，打开“选择变量”菜单，进入符号浏览器。结构体和数组可展开后选择子字段。",
    ])
    add_picture(doc, "hq-03-right-data-watch.png", "图 4：右侧数据源与监视变量。这里可以搜索、显示/隐藏、绑定到画布或曲线。", width=4.1)

    add_h2(doc, "变量监视")
    add_bullets(doc, [
        "“开始监视”会按间隔轮询启用的变量。",
        "间隔越短实时性越好，但 GDB 压力越大。高速数据建议走串口流/OctoLite，而不是高频 GDB 轮询。",
        "变量状态可能为 OK、stale、missing 或 error。出现 error 时先检查 GDB 是否连接、目标是否停止或表达式是否存在。",
        "监视历史会用于曲线、CSV 导出和 MCP telemetry 历史数据。",
    ])

    add_h2(doc, "写变量")
    add_numbered(doc, [
        "确认变量来源是 GDB，不是 stream。",
        "如果目标正在运行，先点击“中断”。",
        "在变量旁边的写入框输入新值并按 Enter。",
        "OctoLink 会执行写入，并立即回读一次校验。",
        "校验成功后再决定是否继续运行目标。",
    ])
    add_callout(doc, "为什么运行时写变量可能失败", "很多 GDB/OpenOCD 组合在目标全速运行时无法稳定读写变量。OctoLink 会尽量给出明确错误；推荐先暂停目标，再写入并回读。")


def plots_dashboard(doc):
    add_h1(doc, "5. 实时曲线与仪表画布")
    add_body(doc, "曲线图适合观察连续变量趋势；仪表画布适合把项目关键状态整理成一个专属调试面板。")
    add_h2(doc, "实时曲线")
    add_bullets(doc, [
        "可以绑定 GDB 变量，也可以绑定串口 stream 变量。",
        "鼠标滚轮用于 X 轴缩放；拖动可查看历史窗口。",
        "游标可测量时间差和值差。",
        "数据量大时建议适当降低监视频率，或使用串口流协议。",
    ])
    add_h2(doc, "仪表画布")
    add_bullets(doc, [
        "常用组件包括数值卡、状态灯、位域、矩阵/热力图、数组条形图、内嵌曲线等。",
        "组件可拖拽、框选、多选并整体移动。",
        "矩阵/热力图适合图像、灰度、传感器阵列等二维数据；大矩阵可滚动查看。",
        "画布布局跟随工作区保存，适合作为项目调试面板交给同事复用。",
    ])
    add_picture(doc, "hq-04-canvas-console.png", "图 5：中心画布与底部 Console。画布用于可视化，Console 用于查看 GDB/OpenOCD/Serial/MCP 日志。", width=6.2)


def serial_stream(doc):
    add_h1(doc, "6. 串口 Console、数据流与协议")
    add_body(doc, "串口是 OctoLink 高速遥测的重要入口。相比 GDB 轮询，串口流更适合高频变量、数组、矩阵和实车调参。")
    add_h2(doc, "串口 Console")
    add_numbered(doc, [
        "选择串口号和波特率。",
        "根据目标固件设置 data bits、stop bits、parity、flow control。",
        "打开串口后，底部 Serial Console 会显示接收和发送记录。",
        "发送区支持文本或十六进制，必要时自动追加 LF/CRLF。",
        "Console 支持清空、复制、保存，避免大量日志长期堆积导致界面卡顿。",
    ])
    add_h2(doc, "数据流解码模式")
    add_kv_table(doc, [
        ("raw", "只显示原始串口内容，不解析变量。"),
        ("line_kv", "解析形如 `key=value` 的行文本，适合快速调试。"),
        ("json_lines", "每行一个 JSON，适合结构化但频率不太高的数据。"),
        ("octolink_binary", "解析 OctoLink Binary 与 OctoLite，适合高频标量、数组、矩阵和 bit matrix。"),
    ], header="解码模式")
    add_h2(doc, "OctoLite 轻量协议")
    add_body(doc, "OctoLite 是为高频嵌入式遥测准备的轻量串口协议。它保留原 OctoLink Binary 的能力，但帧头更短，适合实车快速上报。")
    add_code(doc, "AA | var_id:u8 | type_shape:u8 | seq:u8 | payload_len:u8 | payload | crc")
    add_bullets(doc, [
        "`type_shape` 高 4 位表示数据类型，低 4 位表示形状。",
        "`seq` 用于分片，单帧数据为 `0x00`。",
        "`crc` 是从 `var_id` 到 `payload` 的逐字节 XOR。",
        "矩阵和 bit matrix 的第一个分片包含 `rows, cols`。",
    ])
    add_code(doc, "Octolinker_SendLiteF32(&octo, 1, imu_roll);\nOctolinker_SendLiteU16Array(&octo, 2, adc_values, adc_count);\nOctolinker_SendLiteU8Matrix(&octo, 3, image_u8, rows, cols);\nOctolinker_SendLiteBitMatrix(&octo, 4, packed_bits, rows, cols);")


def agent_bridge(doc):
    add_h1(doc, "7. Agent Bridge 与 MCP")
    add_body(doc, "Agent Bridge 是 OctoLink 的核心能力之一。它把硬件调试能力暴露成 MCP 工具，让 Claude Code、Claude Desktop 或其他 MCP 客户端可以读写变量、读取内存、打断点、控制运行、采样数据和查看调试状态。")
    add_picture(doc, "hq-02-agent-bridge-sidebar.png", "图 6：Agent Bridge 侧栏。这里可以启动 MCP、复制 proxy 命令、打开 Agent 调试窗口。", width=3.45)
    add_h2(doc, "启动 MCP")
    add_numbered(doc, [
        "打开左侧 Agent Bridge。",
        "确认端口，默认 `48731`。",
        "点击“启动”。状态变为运行中后，MCP 客户端即可连接。",
        "如果客户端只支持 stdio，使用 `octolink-mcp-proxy.exe --port 48731` 作为桥接进程。",
    ])
    add_h2(doc, "Claude 项目一键配置")
    add_numbered(doc, [
        "打开工具菜单或 Agent Bridge 中的 Claude 项目配置。",
        "选择目标嵌入式项目目录。",
        "保持“安装 Skill”勾选。",
        "点击“配置项目”。OctoLink 会写入 `.mcp.json`、`.claude/skills/octolink-mcp/SKILL.md` 等文件。",
        "用 Claude Code 打开该项目，并确认 OctoLink GUI 的 MCP 正在运行。",
    ])
    add_picture(doc, "hq-06-tools-menu.png", "图 7：工具菜单中包含 Agent Bridge、Claude 项目配置、调试辅助等入口。", width=4.6)
    add_h2(doc, "可以这样对 Agent 说")
    add_code(doc, "读取当前调试上下文，告诉我 OpenOCD、GDB、目标状态是否正常。\n\n读取 uwTick、imu_data.roll、imu_data.pitch，并总结最近 5 秒的趋势。\n\n在 main.c:55 打断点，运行到断点后读取 motor_state 和错误寄存器。\n\n当 stream 的 motor_speed 大于 100 时开始采样，达到 2000 后停止，把数据集总结给我。")
    add_h2(doc, "MCP 工具能力概览")
    add_feature_table(doc, [
        ("状态查询", "`get_debug_context`、`get_gdb_status`、`get_openocd_status`。", "Agent 先判断环境是否可调试。"),
        ("变量/内存", "`gdb_read_expressions_safe`、`write_gdb_variable`、`read_memory_bytes`。", "读写 GDB 变量、读取寄存器或内存区域。"),
        ("目标控制", "`target_continue`、`target_interrupt`、`target_step/next/finish`、reset。", "运行、中断、单步、复位。"),
        ("断点", "`gdb_set_breakpoint`、`gdb_list_breakpoints`、`gdb_delete_breakpoint`。", "自动化断点调试。"),
        ("串口", "`serial_open`、`serial_write`、`serial_close`。", "Agent 发送命令或测试串口响应。"),
        ("Telemetry", "`telemetry_get_history`、`telemetry_start_capture` 等。", "一次读取历史数据集，或按条件触发采样。"),
    ])


def inspector(doc):
    add_h1(doc, "8. Agent 调试窗口")
    add_body(doc, "Agent 调试窗口是一个独立的轻量 IDE 视图。它不替代主窗口，而是用于显示 Agent 调试过程中的源码、断点、变量、寄存器、调用栈和时间线。")
    add_picture(doc, "hq-08-agent-debug-inspector.png", "图 8：Agent 调试窗口。左侧看目标状态，中间看源码，右侧看时间线、调用栈、寄存器、Locals 和反汇编。", width=6.25)
    add_h2(doc, "主要区域")
    add_kv_table(doc, [
        ("目标状态", "显示 GDB、目标、PC、函数、文件、行号、停住原因和 ELF。"),
        ("断点", "列出当前断点、命中次数和位置。"),
        ("变量监视", "显示 Agent 或用户关注的变量。"),
        ("文件树/源码", "浏览项目文件，当前 PC 行会高亮；可 Ctrl+F 搜索。"),
        ("Timeline", "记录 MCP 调用、断点命中、错误、目标控制等事件。"),
        ("Call Stack / Registers / Locals", "查看调用栈、寄存器和局部变量。目标通常需要处于停止状态。"),
        ("Disassembly / Console", "源码缺失时看反汇编；Console 可输入轻量 GDB/MI 查询。"),
    ], header="Inspector 功能")
    add_callout(doc, "使用建议", "当 Agent 在调试时，把 Inspector 打开并放在旁边。你可以直接看到 Agent 打了哪个断点、停在哪行、读了哪些变量，以及失败原因。")


def advanced(doc):
    add_h1(doc, "9. 历史数据集、触发采样与调参")
    add_body(doc, "最新版本中，OctoLink 会把 GDB watch 和串口 stream 样本缓存到后端 telemetry。Agent 不必每次只读一个瞬时值，可以一次拿到一段时间内的数据集。")
    add_h2(doc, "历史数据")
    add_code(doc, "Tool: telemetry_get_history\nArgs: {\n  \"source\": \"stream\",\n  \"timeWindowMs\": 5000,\n  \"limitPerSeries\": 1000\n}")
    add_body(doc, "适合让 Agent 总结最近 5 秒趋势、提取峰值/均值、判断是否振荡、比较调参前后差异。")
    add_h2(doc, "触发采样")
    add_code(doc, "Tool: telemetry_start_capture\nArgs: {\n  \"name\": \"motor step response\",\n  \"source\": \"stream\",\n  \"key\": \"motor_speed\",\n  \"startCondition\": \"value > 100\",\n  \"stopCondition\": \"value > 2000\"\n}")
    add_bullets(doc, [
        "触发条件支持 `value > 10`、`value <= 0.5`、`v == 1` 等简单表达式。",
        "如果变量、阈值或停止条件不明确，Agent 应先向用户提问。",
        "触发采样只记录已经进入 OctoLink 的 telemetry；它不会自动打开串口或添加 GDB watch。",
    ])


def troubleshooting(doc):
    add_h1(doc, "10. 常见问题与排障")
    add_feature_table(doc, [
        ("OpenOCD 启动失败", "cfg、调试器驱动、USB 权限或目标供电问题。", "先确认调试器可被系统识别，再检查目标 cfg 和 adapter cfg。"),
        ("GDB 连接不上", "OpenOCD 未运行、端口不对、ELF 路径失效。", "先看 OpenOCD Console，再重启 GDB。"),
        ("变量找不到", "ELF 没有符号、优化过高、表达式拼写错误。", "使用 Debug 构建，降低优化，确认变量未被优化掉。"),
        ("写变量失败", "目标仍在运行或变量不可写。", "先中断目标，再写入并回读校验。"),
        ("曲线/界面卡顿", "Console 日志太多、GDB 轮询过快或数据点过多。", "清空 Console，降低 GDB 频率，高频数据改用串口流。"),
        ("MCP 工具超时", "GDB/OpenOCD 状态不同步或连接卡住。", "调用 health check，必要时 recover session 或重启 GDB/OpenOCD。"),
        ("Claude 看不到工具", "MCP 未启动、proxy 路径错误、项目配置未生效。", "确认 Agent Bridge 绿灯，重新运行一键配置，重启 Claude Code。"),
        ("源码定位失败", "Inspector 的源码根目录不对。", "在 Inspector 设置 source root 为固件项目根目录。"),
    ])
    add_h2(doc, "交接给同事前的检查清单")
    add_bullets(doc, [
        "工作区可以正常打开，路径没有指向你本机的临时目录。",
        "OpenOCD 目标 cfg 和调试器 cfg 都是正确项目需要的，不再使用默认 H7/DAPLink。",
        "ELF 文件能加载，变量树能展开关键结构体和数组。",
        "至少添加一个基础变量，例如 `uwTick`，能开始监视。",
        "串口能打开并收到数据，解码模式设置正确。",
        "Agent Bridge 能启动 MCP，Claude 项目配置已经写入目标项目。",
    ])


def appendix(doc):
    add_h1(doc, "附录 A：推荐工作流")
    add_kv_table(doc, [
        ("普通变量观察", "ELF/GDB 连接 -> 添加变量 -> 开始监视 -> 绑定曲线。"),
        ("实车高频调参", "固件接入 OctoLite -> 串口选择 octolink_binary -> 绑定 stream 曲线/矩阵 -> Agent 读取 telemetry 历史。"),
        ("定位崩溃", "目标停止 -> debug_capture_fault_context -> 查看 PC/调用栈/故障寄存器 -> Inspector 打开源码。"),
        ("Agent 自动调试", "启动 MCP -> Claude 项目配置 -> Agent 先 get_debug_context -> 再按用户授权读写/运行/断点。"),
        ("项目交付", "保存工作区 -> 导出/同步源码和 ELF -> 提供本手册 -> 说明硬件连接和安全限制。"),
    ], header="场景与步骤")
    add_h2(doc, "附录 B：术语")
    add_kv_table(doc, [
        ("ELF", "带符号信息的固件产物，OctoLink 用它识别变量、类型和源码位置。"),
        ("OpenOCD", "连接调试器与目标芯片的服务，给 GDB 提供远程调试接口。"),
        ("GDB", "调试器，负责表达式求值、读写变量、断点和单步。"),
        ("Stream 变量", "从串口数据流解码出的变量，不依赖 GDB。"),
        ("MCP", "Model Context Protocol，Agent 调用外部工具的协议。"),
        ("Inspector", "OctoLink 的 Agent 调试窗口，用于观察 Agent 调试过程。"),
    ])


def main():
    doc = Document()
    configure_doc(doc)
    cover(doc)
    contents(doc)
    overview(doc)
    quickstart(doc)
    device_debug(doc)
    variables(doc)
    plots_dashboard(doc)
    serial_stream(doc)
    agent_bridge(doc)
    inspector(doc)
    advanced(doc)
    troubleshooting(doc)
    appendix(doc)
    doc.save(OUT)
    print(OUT)


if __name__ == "__main__":
    main()
