# Bambu Deck 源码

插件代码位于 `com.ulanzi.bambudeck.ulanziPlugin/`。模拟 MQTT、云端认证、凭据桥接和单元测试位于 `test/`，预览与打包工具位于 `scripts/`。第三方许可见插件内的 `licenses/`。

使用独立安装的 Node.js 20.12.2，从插件目录执行以下命令。回环 TLS 测试使用开发机 OpenSSL 生成临时证书。

```sh
npm ci --omit=optional --ignore-scripts
npm test
npm run assets
npm run package
node ../test/archive-smoke.mjs
```

解包检查使用本机模拟 WebSocket 和 MQTT，后者监听回环地址的 TCP 8883。打包读取锁文件并收录运行依赖，构建工具与测试脚本留在源码目录。

要生成云端配置 PNG，令 `BAMBUDECK_PLAYWRIGHT_ENTRY` 指向本地开发用 Playwright 的 `index.mjs`，再运行 `node ../scripts/render-cloud-preview.mjs`。脚本用无界面 Chromium 和模拟 SDK 响应验证页面，拦截外部请求。
