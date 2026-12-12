# Bambu Deck R2.0 Beta 源码

`com.ulanzi.bambudeck.ulanziPlugin/` 包含插件。旧版 12 个 Action 的清单位于测试夹具，新增 5 个 AMS 与 4 个打印机 Action。发布资源的七种语言由 `i18n/` 生成。许可见插件的 `licenses/` 及各 npm 依赖。

在插件目录使用 Node.js 20.12.2 或更新版本执行：

```sh
npm ci --omit=optional --ignore-scripts
npm test
npm run assets
npm run package
node ../test/archive-smoke.mjs
```

`npm test` 使用 Node.js 测试工具，本地 TLS Broker 需要 OpenSSL 和回环监听权限。包检查在回环地址的 TCP 8883 上启动模拟打印机。安装包在源码目录的上一层生成。

`test/simulator-r2.mjs` 是官方 Ulanzi 模拟器的集成验证。可通过 `BAMBU_SIMULATOR_DIR`、`BAMBUDECK_PLAYWRIGHT_ENTRY` 和 `PLAYWRIGHT_BROWSERS_PATH` 指定安装了依赖的 SDK 模拟器、Playwright 和 Chromium。图像工具解压到本源码目录旁的 `image-render-test/` 后，使用 `node test/simulator-r2.mjs` 运行。测试占用本机回环端口 39069 和 8883。

`scripts/render-cloud-preview.mjs` 验证七种语言界面和 Token 帮助页。使用 `BAMBUDECK_PREVIEW_CHECK_ONLY=1` 只验证。外部网络请求被拦截。
