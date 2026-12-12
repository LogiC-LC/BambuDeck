# Bambu Deck R2.0-beta.3 — AMS 显示优化开发报告

日期：2026-12-09  
版本号：`2.0.0-beta.3`（基线：`2.0.0-beta.2`）  
交付测试包：[BambuDeck-R2.0-beta.3-Windows-macOS.zip](BambuDeck-R2.0-beta.3-Windows-macOS.zip)  
SHA-256 校验：[SHA256SUMS-R2.0-beta.3.txt](SHA256SUMS-R2.0-beta.3.txt)（`8acf9e81a099ef93bf9d431e060508f02821ce61f5b5e8f643e37f066c62bc62`）

> 严格保留历史版本交付包（`R1.2.1`、`R2.0-beta.1`、`R2.0-beta.2` 均已通过 SHA-256 复核未改动）；本次仅本地生成测试包，未经用户实机验收确认不发布正式版本。

---

## 改动

本次改动严格限定在 AMS 展示层，**不修改** `plugin/ams/state.js` 底层数据解析、MQTT 通信/自动刷新/数据陈旧恢复机制（`session.js`、`state.js`、`registry.js`、`host.js`）、用户配置/多打印机固定绑定/云账号逻辑，以及其余 19 个 Action 的界面与全部 21 个 Action UUID。通过与 `BambuDeck-R2.0-beta.2-Windows-macOS.zip` 逐文件哈希比对，安装包内仅变更以下 5 个文件：

- **`plugin/ams/display.js`**
  - 复用既有 `amsOverview`（`com.ulanzi.ulanzistudio.bambudeck.amsOverview`）实现**方案 A：AMS 总览**数据模型：
    - 规范单元标识：标准 AMS（`id 0–3`）映射为 `AMS A / B / C / D`（紧凑态 `A / B / C / D`）；单槽 `AMS HT`（`id 128–135`）映射为 `AMS HT` / `AMS HT-A`；扩展多槽设备（如 AMS 3H `id 32`）保留原 ID 并按每行最多 4 槽分段，不虚构任何不存在的料槽。
    - 外置料架（`vt_tray` / `vir_slot`）独立归类为 `kind: 'external'`，绝不混入 AMS 单元或被误标为 `AMS A/B`；有 AMS 时仅在已装载或正在进料时以独立行展示，无 AMS 时独占画布并展示本地化外置料架名称。
    - 导出 `amsOverviewPageCount(ams)`，用于 4 组以上 AMS 或含外置料架超 4 行时的准确按行分页。
  - 复用既有 `amsCurrent`（`com.ulanzi.ulanzistudio.bambudeck.amsCurrent`）实现**方案 B：当前 AMS**数据模型：
    - 随实际进料槽（优先 `snow`，回退 `tray_now`）自动切换到当前正在进料的 AMS 单元或外置料架。
    - 按真实料槽数输出色块（标准 AMS / AMS Lite 为 4 槽、AMS HT 与外置料架为 1 槽、非标准设备为实际槽数），不虚构料槽。
    - 左侧格式化为 `02 · PLA`（1-based 两位槽位号 + 耗材类型，外置料架为 `外 · TPU` / `EXT · TPU`），右侧为真实余量百分比（如 `52%`），未知余量统一显示 `--`。
    - 无进料时自动回退显示首个已连接 AMS 单元色块（无绿色高亮）与本地化“无进料 / `--`”提示。
  - 其余 3 个 AMS Action（`amsSlot`、`amsEnvironment`、`amsDrying`）保持原样不变。
- **`plugin/render.js`**
  - 按 `196×196 px` 设计规范独立实现 `renderAmsOverview` 与 `renderAmsCurrent`：画布背景 `#141819`、高亮描边 `#39E75F`、主文字 `#F5F5F5`、次文字 `#A0A0A0`、空槽 `#303438`、圆角矩形色块；不强制绘制参考图外围装饰绿框。
  - **方案 A 自适应布局**：
    - 1 组 AMS / AMS Lite / AMS HT / 仅外置料架：采用顶部单元头 + 大面积全宽圆角色块（单组 4 槽色块高达 `36×108 px`），充分利用画布空间，绝不按 4 组缩微尺寸绘制。
    - 2 / 3 / 4 组：随行数动态调整色块高度与间距（2 组行高 ~`72 px`、3 组 ~`48 px`、4 组 ~`35 px`），移除冗余标题、槽位数字与多余边框；外置料架通过分隔线与独立标签胶囊与 AMS 明确区分；超过 4 行时在底部展示紧凑分页圆点。
  - **方案 B 视觉布局**：顶部居中展示绿色 AMS/料盘图标 + 当前单元名称，中部横向大尺寸色块（4 槽 `36×66 px`，单槽 `96×66 px`）并以 `4 px` 亮绿描边高亮当前进料槽且保留耗材真实颜色，底部采用横竖分隔线划分 `02 · PLA` 与 `52%` / `--` 信息区。
  - **高对比度状态区分**：
    - 黑色/深色耗材（相对亮度 `< 0.14`，如 `#000000`、`#1A1D1F`）：保留真实深色填充，叠加 `#808A92` 清晰外沿与顶部柔和反光高光条，与平涂深灰 `#303438` + 中央微弱凹陷短横线的空槽形成清晰区分。
    - 白色/高光耗材（亮度 `> 0.85`）：附加 `#AEB6BE` 细边保持轮廓清晰。
    - 亮绿系耗材处于当前进料态时，在 `#39E75F` 粗描边内侧增加 `1.5 px` 深色隔离缝，避免高亮与填充融色。
    - 未知状态（未识别类型、扫描未稳定或颜色缺失）采用 45° 灰色斜纹 SVG `<pattern>`。
    - 数据陈旧（`stale`）时两种方案均自动压缩色块垂直间距并在底部以琥珀色 `#FFC270` 清晰显示本地化“数据陈旧”，数据恢复后立即消除。
- **`plugin/controller.js`**
  - 仅更新 `amsOverview` 按键翻页逻辑为调用 `amsOverviewPageCount(ams)`，确保 4 组以上 AMS（如 `4×AMS + AMS HT` 或 `3×AMS + 2×AMS HT`）按键翻页精准切换。
- **`package.json` & `manifest.json`**
  - 版本号更新为 `2.0.0-beta.3`，保留全部 21 个 Action 定义与 UUID，新增 `ams-ui.test.mjs` 到默认测试脚本。
- **新增测试与预览脚本**（仅位于源码仓库 `test/` 与 `scripts/`，不打包进运行插件）
  - `test/ams-ui.test.mjs`：覆盖全部 13 类 AMS 显示与交互场景及 7 语言验证。
  - `test/simulator-ams.mjs`：Ulanzi 官方模拟器实测脚本。
  - `scripts/render-ams-previews.mjs`：使用 Chromium 实际渲染 20 张 `196×196` PNG 预览图与 `196px + 72px` 对照总览图。

---

## 结果

| 验证项 | 覆盖内容 | 结果 |
|---|---|---|
| 全量自动化测试（`npm test`） | `core`、`cloud`、`r2`、`stale-recovery`、`ams-ui`、`wire` 共 **58 项**（含单/双/三/四/五组 AMS、AMS Lite、AMS HT、外置料架、空槽、黑/白/亮绿耗材、未知余量、多色换槽、多打印机切换与固定绑定、2.5h 长时间防陈旧模拟、真实 TLS/MQTT 线级测试、7 语言与 `< 4096 B` 体积检查） | **58 / 58 全部通过**（43.4s） |
| `196×196` 实际渲染与小屏视觉核验 | 使用 Chromium 实际渲染 20 张 `196×196` PNG 预览及 `72×72` 模拟小屏对照矩阵（[ams-preview-matrix.png](previews-R2.0-beta.3/ams-preview-matrix.png)），人工核验黑耗材 vs 空槽、白色耗材、斜纹未知态、外置料架隔离、单组放大与 `72px` 文字可读性 | **20 / 20 通过，无裁切重叠** |
| Ulanzi 官方模拟器实测（`simulator-ams.mjs`） | 真实 `plugin/app.js` + 官方模拟器 + 双台本地 TLS MQTT 打印机（`1×AMS` 与 `4×AMS + AMS HT`）：验证单组放大、切机自动切为 4×AMS、多色打印中换槽自动从 `AMS A` 切到 `AMS B`（`02 · PETG | --`）、按键翻页至第 2 页 `AMS HT`（[R2.0-beta.3-Ulanzi-Simulator.png](previews-R2.0-beta.3/R2.0-beta.3-Ulanzi-Simulator.png)） | **全部通过，0 页面错误** |
| 安装包构建与冒烟测试（`package.mjs` / `archive-smoke.mjs`） | 生成 `BambuDeck-R2.0-beta.3-Windows-macOS.zip` 及 `SHA256SUMS-R2.0-beta.3.txt`，校验依赖版本、无原生二进制、21 Action 清单、7 语言文件、解包运行 WebSocket + TLS MQTT + 加密设置与清理退出 | **全部通过** |
| 改动范围与历史包完整性复核 | 对比 `beta.2` 与 `beta.3` 压缩包仅 5 个预期文件变化（`ams/state.js`、`session.js`、`state.js`、`registry.js`、`host.js` 零字节变动）；`shasum -a 256 -c` 校验 `R1.2.1`、`R2.0-beta.1`、`R2.0-beta.2`、`R2.0-beta.3` | **4 / 4 OK** |

主要 196×196 实际渲染预览文件位于 `output/previews-R2.0-beta.3/`：
- 总览矩阵与模拟器截图：`ams-preview-matrix.png`、`R2.0-beta.3-Ulanzi-Simulator.png`
- 方案 A 预览：`schemeA-1-ams.png`、`schemeA-2-ams.png`、`schemeA-3-ams.png`、`schemeA-4-ams.png`、`schemeA-5-ams-p1.png`、`schemeA-5-ams-p2.png`、`schemeA-ams-lite.png`、`schemeA-ams-ht.png`、`schemeA-external-only.png`、`schemeA-ams-plus-external.png`、`schemeA-black-white-empty.png`、`schemeA-stale.png`
- 方案 B 预览：`schemeB-ams-a-52.png`、`schemeB-ams-b-swap.png`、`schemeB-ams-lite.png`、`schemeB-ams-ht.png`、`schemeB-external.png`、`schemeB-nofeed.png`、`schemeB-stale.png`、`schemeB-en-external.png`

---

## 问题

1. **真实实体硬件屏幕观感待实机确认**：本次已在 Chromium `196×196`、`72×72` 模拟尺寸及 Ulanzi 官方模拟器中完成核验，但实体 Ulanzi Deck LCD 的亮度、视角与高饱和色块偏色需在真机上最终确认（尤其是纯黑耗材 `#000000` 与 `#303438` 空槽在实体屏幕背光下的对比度）。
2. **多种真实 AMS 硬件组合待实机覆盖**：AMS Lite、AMS 2 Pro、AMS HT、多台 AMS 级联及多色打印换料瞬间的实时报文顺序已在自动化测试中模拟，但不同机型固件上报 `tray_color`、`tray_sub_brands`、`snow`、`tray_now` 及外置料架 `vt_tray` 的边界行为仍需实机验证。
3. **长耗材名称截断策略**：当 `tray_sub_brands` 返回极长自定义耗材名（如超过 13 字符宽度）时，方案 B 底部左侧会自动缩字并在超长时末尾省略号截断，实机若遇到特殊品牌名称可再按反馈微调。
4. **Windows 平台实机运行待验证**：本次打包清单、跨平台路径、零原生依赖及字体栈（`Segoe UI` / `Microsoft YaHei`）已核查，实际测试在 macOS 执行，Windows 上 Ulanzi Studio 实体显示与字体基线需实机复核。

---

## 下一步

1. **安装 `R2.0-beta.3` 进行真机测试**：退出 Ulanzi Studio，用 `output/BambuDeck-R2.0-beta.3-Windows-macOS.zip` 内的 `com.ulanzi.bambudeck.ulanziPlugin` 替换插件目录（Windows：`%APPDATA%\Ulanzi\UlanziDeck\Plugins`；macOS：`~/Library/Application Support/Ulanzi/UlanziDeck/Plugins`），原配置与凭据自动保留。
2. **重点实机核验项**：
   - 将 **AMS 耗材总览（方案 A）** 与 **当前使用耗材（方案 B）** 拖入实体 Deck 按键，分别在单组 AMS、多组 AMS、AMS Lite / AMS HT 与外置料架场景下确认实体小屏可读性。
   - 在多色打印换料期间观察方案 B 是否随实际进料槽自动切换单元与高亮色块，并检查黑色/白色耗材与空槽的肉眼区分度。
   - 验证多打印机切换、固定绑定及长时间运行后的自动刷新与陈旧恢复仍保持 `beta.2` 稳定性。
3. **根据实机反馈决定微调或发布**：若实机发现任何字体大小、色块对比度或固件字段兼容问题，先迭代修正；待实机验收通过后再确认正式发布版本。
