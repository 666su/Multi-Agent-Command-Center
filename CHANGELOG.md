# Changelog

## 0.9.3 — 2026-12-18

- 桌面端与 Android：合并官方叠号 v0.9.3，新增 Gemini 原生协议、全量备份/恢复、诊断日志、匿名使用统计、桌面控制队列、启动兜底及多项协议稳定性修复。
- 定制保留：指挥中心标签页、每账号独立浏览器指纹、Android 底部「指挥」标签、`com.mcc.diehao` 包名、自建同步服务配套。
- 隐私：匿名使用统计默认关闭；诊断日志仅本地保存，不上报官方服务器。
- Windows：代理账号首屏加载超时由官方 15 秒调整为 45 秒，修复“代理测试 200 但 Muse 页面提示加载超时”的问题。
- 桌面端/Android：CSP 增加 `style-src-attr 'unsafe-inline'`，修复 0.9.3 引入 nonce 后指挥中心内联样式失效、iframe 只显示一小块的问题。
- 发布：Windows 安装包、便携版与 Android arm64 APK 更新到 0.9.3。

## 0.9.1 — 2026-12-17

- 桌面端：每个账号自动获得独立浏览器指纹（`hardwareConcurrency`、`deviceMemory`、屏幕分辨率、WebGL vendor/renderer、Canvas 噪声），同一账号重启后保持不变。
- 桌面端：Windows WebView2 增加 WebRTC IP 防泄漏参数。
- 弹窗 / 小豆 SSO 窗口沿用账号指纹。
- Android：新增「叠号账号中心 + 指挥中心」版本，底部第 4 个「指挥」标签内嵌 MCC 控制面；保留叠号原生的多端加密同步，可把桌面端账号登录态同步到手机。
- Android：GitHub Actions 构建 universal APK，使用公开的 DSH 示例签名密钥（`dsh-release.keystore`）签名以便覆盖升级；包名 `com.mcc.diehao`。
- 文档：新增《09-指纹隔离说明》《10-安卓版说明》。

## 0.9.0 — 2026-12-17

- 桌面端：基于叠号代码，账号中心保留平台入口、账号列表、独立代理/时区/Cookie/登录态与原生网页界面。
- 桌面端：新增「指挥中心」标签页，以 iframe 嵌入控制面。
- 控制面：任务中心、DSH ACP 真实执行、实时日志、审批、取消、重试、产物、会话历史。
- 手机端：Android WebView 客户端，与桌面端连接同一控制面。
- 部署：`deploy/install-vps.sh` 一键安装 Node 24、DSH、nginx、systemd、swap。
- 发布：Windows 安装包、便携版与 Android APK。

## 0.2.0 — 2026-12-17

- 独立控制面与 Electron 轻量客户端。
- 账号管理、Agent 注册、凭证保险库（DPAPI）、审批与审计。
- 浏览器独立配置启动、Token Cookie、审计脱敏。

## 0.1.0 — 2026-12-17

- Phase 0 审计与 Phase 1/2 MVP：SQLite、DSH ACP 连接器、任务状态机、产物快照。
