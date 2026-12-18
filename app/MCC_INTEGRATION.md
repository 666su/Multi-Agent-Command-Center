# MCC 指挥中心集成（本仓库内的桌面端代码）

本目录的代码基于 [叠号](https://github.com/ldjx7/multi-agent-account-manager) v0.9.3（Apache-2.0），已作为**独立新仓库的一部分**纳入本项目，不再设置 upstream remote。

## 定制内容

1. `src/extensions/local/index.ts`（新增）
   - 叠号自带的本地扩展机制（`src/extensions/index.ts` 的 `import.meta.glob("./local/index.ts")`）会自动加载。
   - 注册桌面标签页「指挥中心」：`fullWidthStage: true`、`hidesNativeWebview: true`。
   - 标签页内首次填写 VPS 控制面地址 + 配对令牌（存 localStorage），然后用 iframe 嵌入控制面 Web UI。
2. `src-tauri/tauri.conf.json`
   - CSP 的 `frame-src` 增加 `http: https:`，允许嵌入远程控制面。
3. `.gitignore`
   - 去掉 `src/extensions/local/` 的忽略，使本扩展随仓库提交。
4. 每账号独立浏览器指纹
   - `src-tauri/src/platform.rs`：由 `provider:uuid` 派生稳定种子，注入 CPU/内存/屏幕/WebGL/Canvas 指纹及 Windows WebRTC 防泄漏参数。
   - `src-tauri/src/session_manager/webview_lifecycle.rs`、`auth_providers.rs`：主账号窗口、弹窗、小豆 SSO 均注入同一指纹。
5. 移动端「指挥」标签
   - `src/main.ts`：底部新增第 4 个「指挥」标签，填写 MCC 控制面地址与配对令牌后用 iframe 嵌入；配置存 localStorage。
6. Android
   - `src-tauri/tauri.android.conf.json`：包名覆盖为 `com.mcc.diehao`，便于与官方包区分及覆盖升级。
7. 隐私
   - 匿名使用统计默认关闭（`observability.rs`、`storage.rs`）；诊断日志仅本地保存，不上报官方服务器。

账号中心（平台入口、账号列表、新增账号、独立代理/时区/Cookie、原生网页容器）沿用叠号实现；官方 v0.9.3 的 Gemini 原生协议、全量备份/恢复、诊断日志、控制队列等也已并入。

## 构建

```powershell
npm ci
npm run build
node scripts\fetch-sing-box.mjs --targets x86_64-pc-windows-msvc
copy src-tauri\binaries\sing-box-x86_64-pc-windows-msvc.exe src-tauri\binaries\sing-box-x86_64-pc-windows-gnu.exe
npm run tauri -- build --config src-tauri/tauri.desktop.conf.json
```

> Windows GNU 工具链下若遇到 `export ordinal too large`，可临时将 `src-tauri/Cargo.toml` 的 `crate-type` 去掉 `"cdylib"` 后再构建桌面端；Android 构建需保留 `"cdylib"`。

## 许可证

保留 `LICENSE`（Apache-2.0）与版权/致谢信息；对外分发请同时保留本说明与根目录的 `THIRD_PARTY_NOTICES.md`。
