# Bambu Deck R2.0-beta.5 源码

`com.ulanzi.bambudeck.ulanziPlugin/` 包含插件。旧版 12 个 Action 的清单位于测试夹具，新增 5 个 AMS 与 4 个打印机 Action。发布资源的八种语言由 `i18n/` 生成。许可见插件的 `licenses/` 及各 npm 依赖。

在插件目录使用 Node.js 20.12.2 或更新版本执行：

```sh
npm ci --omit=optional --ignore-scripts
npm run assets
npm test
npm run package
node ../test/archive-smoke.mjs
```

`npm test` 使用 Node.js 测试工具，本地 TLS Broker 需要 OpenSSL 和回环监听权限。包检查在回环地址的 TCP 8883 上启动模拟打印机。安装包在源码目录的上一层生成。

`test/simulator-r2.mjs` 是官方 Ulanzi 模拟器的集成验证。可通过 `BAMBU_SIMULATOR_DIR`、`BAMBUDECK_PLAYWRIGHT_ENTRY` 和 `PLAYWRIGHT_BROWSERS_PATH` 指定安装了依赖的 SDK 模拟器、Playwright 和 Chromium。图像工具解压到本源码目录旁的 `image-render-test/` 后，使用 `node test/simulator-r2.mjs` 运行。测试占用本机回环端口 39069 和 8883。

`scripts/render-cloud-preview.mjs` 验证八种语言界面和 Token 帮助页。使用 `BAMBUDECK_PREVIEW_CHECK_ONLY=1` 只验证。外部网络请求被拦截。


## 插件市场 Banner

三张中英双语 PNG 保存在插件的 `assets/banners/`，由 `scripts/generate-assets.mjs` 写入 Manifest 顶层 `Banner` 数组。顺序为打印监控主图、21 项功能、AMS 耗材监控。更换图片时保留文件名和 960 × 640 尺寸，设备图许可随包保存在 `assets/devices/LICENSE`。安装包测试会核对顺序、路径、图片格式、尺寸和许可。

## 国际化回归验证

在本目录的 `i18n/` 修改翻译，在 `scripts/token.template.html` 修改帮助页模板。执行 `npm run assets` 后生成宿主语言文件、Manifest、页面文案包和静态帮助页。根目录语言文件按 SDK 采用 `zh_CN`、`zh_HK`、`en`、`ja_JP`、`de_DE`、`ko_KR`、`pt_PT`、`es_ES`。默认语言为英文。帮助页为八种语言各提供两个固定地区入口。页内切换语言和账号地区相互独立，不回写主界面。

可选截图测试沿用已有开发环境，需要上文所列的模拟器和浏览器路径。从本源码根目录依次执行以下命令，各模拟器测试需要独占端口。

```sh
node scripts/render-cloud-preview.mjs
node test/simulator-i18n.mjs
node test/simulator-ams.mjs
```

如需复现历史回退问题，请将原始 beta.3 和 beta.4 安装包放在源码目录的上一层，以环境变量 `BAMBU_COMPARE_BETA3=1` 执行 `node test/simulator-i18n.mjs`。模拟器截图只扩大外层滚动区域以展示 21 项，插件样式保持原样。模拟器与 Playwright 都不进入安装包。

## 启动回归

在源码根目录运行 `node test/inspector-startup.mjs` 可用本地 Chromium、真实 PI SDK 和模拟 WebSocket 验证断连、丢包、迟到、重复、文件异常和凭据状态切换。请先构建资源并设置 Playwright 环境变量。运行 `node test/startup-compare.mjs` 可在临时目录重放三版的乱序和凭据延迟场景，需要将 beta.3、beta.4 和 beta.5 双平台安装包放在源码目录的上一层。测试均不读取真实凭据。安装包冷启动与模拟器测试不能确认真实 Studio 重启结果。
