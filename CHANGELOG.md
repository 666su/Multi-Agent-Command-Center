# Changelog

## 0.9.5 — 2026-12-19

- 保活：设置 → 智能与保活 新增「自定义保活账号」；可按账号勾选要后台保活的账号，列表按平台分组并跟随首页顺序。
- 保活：勾选后只自动保活这些账号；未勾选账号保存后退出后台保活，不再自动预热；已勾选账号不会被 LRU、空闲回收或 Windows 挂起清掉；全局保活窗口上限仍生效，超出会提示。
- 保活：全部不勾选时恢复原来的自动保活模式（按上限保留最近使用的账号）；后台轮询与 Telegram 通知不受影响。
- 隐私：沿用 0.9.4 的发布构建隐私处理，不包含个人账号名、Bot Token/Chat ID、服务器地址或构建机路径。
- 发布：Windows 安装包、便携版与 Android arm64 APK 更新到 0.9.5（自定义保活为桌面端功能）。

## 0.9.4 — 2026-12-18

- 通知：新增 Telegram 机器人通知，支持 Bot Token / Chat ID / 可选 API 地址与 HTTP 代理；AI 回复以「我是 账号名」开头转发，群聊带群名；长消息自动拆成多条，不再截断。
- 通知：可按平台分组逐账号选择是否转发到 Telegram；取消勾选只影响 TG，不影响本机弹窗；列表顺序跟随首页账号顺序（平台组按首页平台顺序，组内按首页当前排序）。
- 后台轮询：Muse / Hark 账号在对话框未打开时也会检测新回复并通知。
- 配置校验：拒绝把 Telegram 网页地址填成 Bot API 地址；只接受 http/https 代理；Token/Chat ID 已填但未启用时会提示。
- 隐私：发布构建移除个人服务器地址、Bot 用户名/账号名等测试标识；Telegram Token/Chat ID 仅保存在本机设置，不随仓库或同步包上传。
- 构建：Windows GNU 构建使用 `rlib` 规避 MinGW ld 导出上限；Android 构建保持 `staticlib` / `cdylib` / `rlib` 完整列表。
- 发布：Windows 安装包、便携版与 Android arm64 APK 更新到 0.9.4。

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
