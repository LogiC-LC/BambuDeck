# Bambu Deck

Bambu Deck 是用于在 Ulanzi Deck 上查看拓竹打印机状态的监控插件。它支持局域网和拓竹云连接，提供 21 个可自由排列的按键，涵盖打印进度、剩余时间、温度、层数、任务、连接状态、AMS 耗材监控（方案 A 自适应总览 / 方案 B 当前 AMS / 单槽 / 温湿度 / 烘干）以及多打印机切换与固定绑定。

Bambu Deck is a read-only Bambu Lab printer monitor for Ulanzi Deck. It includes 21 actions and supports LAN MQTT, Bambu Cloud, multi-AMS visualization (Scheme A overview & Scheme B current AMS), and multi-printer switching/pinning. The plugin and its local Access Token guide follow the language selected in Ulanzi Studio.

## 下载与安装 · Installation

### 测试版 · R2.0-beta.5

修复启动时的按键恢复和配置加载，增加脱敏诊断，Access Token 帮助页支持八种语言。Windows 与 macOS 的真实 Studio 重启仍待验收。

This beta improves startup recovery and adds an eight-language Access Token guide. Studio restart testing on Windows and macOS is pending.

- [Windows / macOS 安装包](BambuDeck-R2.0-beta.5-Windows-macOS.zip)
- [完整源码](BambuDeck-R2.0-beta.5-Source.zip) · [SHA-256](SHA256SUMS-R2.0-beta.5.txt)
- [修复报告](BambuDeck_R2.0-beta.5_Startup_I18n_Fix.md) · [模拟测试与截图](BambuDeck-R2.0-beta.5-Evidence.zip)

### 历史测试版 · R2.0-beta.3（AMS 显示优化 + 多打印机 + 陈旧自动恢复）
- [R2.0-beta.3 安装包 · Windows and macOS](BambuDeck-R2.0-beta.3-Windows-macOS.zip)
- [SHA-256 校验](SHA256SUMS-R2.0-beta.3.txt)
- [R2.0-beta.3 开发与验收报告](BambuDeck_R2.0-beta.3_AMS_UI_Optimization.md)

![AMS Scheme A & B 196x196 and 72px previews](previews-R2.0-beta.3/ams-preview-matrix.png)

### 稳定版 · R1.2.1
- [R1.2.1 安装包 · Windows and macOS](BambuDeck-R1.2.1-Windows-macOS.zip)
- [Windows / macOS 安装与验收说明](R1.2.1_Windows-macOS_安装说明.md)
- [SHA-256 校验](SHA256SUMS-R1.2.1.txt)
- [配置页预览](previews-R1.2.1/inspector-de.png) · [本地图文教程预览](previews-R1.2.1/token-guide.png)

![Bambu Deck key previews in seven languages](previews-R1.2.1/localized-keys.png)

## 开发 · Development

[源码构建与模拟测试](source/README.md) · [R2.0-beta.3 开发报告](BambuDeck_R2.0-beta.3_AMS_UI_Optimization.md) · [R1.2.1 开发报告](BambuDeck_R1.2.1_开发报告.md) · [日志位置与导出](R1.1_日志与导出.md)

项目原创代码采用 [MIT 许可证](LICENSE)。[第三方许可证与声明](source/com.ulanzi.bambudeck.ulanziPlugin/licenses/NOTICE.txt)
