# MCC 指挥中心集成（本仓库内的桌面端代码）

本目录的代码源自 [叠号](https://github.com/ldjx7/multi-agent-account-manager)（Apache-2.0，提交 `d3a228e`，v0.9.0），已作为**独立新仓库的一部分**纳入本项目，不再设置 upstream remote，也不自动跟随上游更新。

## 修改内容

1. `src/extensions/local/index.ts`（新增）
   - 叠号自带的本地扩展机制（`src/extensions/index.ts` 的 `import.meta.glob("./local/index.ts")`）会自动加载。
   - 注册桌面标签页「指挥中心」：`fullWidthStage: true`、`hidesNativeWebview: true`。
   - 标签页内首次填写 VPS 控制面地址 + 配对令牌（存 localStorage），然后用 iframe 嵌入控制面 Web UI。
2. `src-tauri/tauri.conf.json`
   - CSP 的 `frame-src` 增加 `http: https:`，允许嵌入远程控制面。
3. `.gitignore`
   - 去掉 `src/extensions/local/` 的忽略，使本扩展随仓库提交。
4. `src-tauri/src/platform.rs`、`session_manager/webview_lifecycle.rs`、`session_manager/auth_providers.rs`（0.9.1）
   - 按账号 UUID 派生独立浏览器指纹：`hardwareConcurrency`、`deviceMemory`、屏幕、WebGL vendor/renderer、Canvas 噪声。
   - 主账号 WebView、弹窗、小豆 SSO 窗口均注入。
   - Windows WebView2 增加 WebRTC IP 防泄漏参数。

账号中心（平台入口、账号列表、新增账号、独立代理/时区/Cookie、原生网页容器）沿用叠号原实现；0.9.1 在其上增加每账号独立指纹。

## 构建

```powershell
npm ci
npm run build
node scripts\fetch-sing-box.mjs --targets x86_64-pc-windows-msvc
copy src-tauri\binaries\sing-box-x86_64-pc-windows-msvc.exe src-tauri\binaries\sing-box-x86_64-pc-windows-gnu.exe
npm run tauri -- build --config src-tauri/tauri.desktop.conf.json
```

## 许可证

保留 `LICENSE`（Apache-2.0）与版权/致谢信息；对外分发请同时保留本说明与根目录的 `THIRD_PARTY_NOTICES.md`。
