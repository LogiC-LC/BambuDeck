# Bambu Deck R1.2.1 开发报告

## 改动

移除插件配置页和 Token 图文教程的语言选择。Studio 的语言统一决定动作列表、配置页、按键文字和完成提醒。打开本地教程时，配置页会传入当前 Studio 语言和账号地区。旧版单独保存的语言值在升级后自动忽略。

## 结果

33 项单元及模拟测试通过。浏览器验证了七种 Studio 语言和本地教程的传递，压缩包模拟启动验证了旧配置和语言切换。统一 ZIP 通过 SHA-256 校验。 [模拟测试](R1.2.1-Mock-Test.tap) · [UI 检查](R1.2.1-UI-Mock-Test.txt) · [包内自检](R1.2.1-Archive-Mock-Test.txt)

## 问题

Windows、macOS 的真实 Studio 与实体 Deck 仍待用户验收。

## 下一步

在 Studio 切换语言后，重新打开 Bambu Deck 按键配置，再点「如何获取 Token」核对教程语言。 [统一安装包](BambuDeck-R1.2.1-Windows-macOS.zip) · [安装及验收说明](R1.2.1_Windows-macOS_安装说明.md) · [SHA-256](SHA256SUMS-R1.2.1.txt)
