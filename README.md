# Multi-Agent Command Center

多 AI 账号与本地 Agent 的统一指挥平台。

- **桌面端**：Windows 应用，账号中心基于 [叠号](https://github.com/ldjx7/multi-agent-account-manager) 的代码（独立仓库，不跟踪上游），支持多平台账号、独立代理/时区/Cookie/登录态、**每账号独立浏览器指纹**、原生网页容器；新增「指挥中心」标签页嵌入 VPS 控制面。
- **服务端**：Node.js + SQLite 控制面，24 小时运行，通过 DSH ACP 真实执行任务，支持审批、取消、产物与审计。
- **手机端**：Android WebView 客户端，与桌面端连接同一台 VPS，任务/审批/产物互通。

![账号中心](docs/screenshots/mcc-account-dialog.png)

![指挥中心](docs/screenshots/mcc-command-center.png)

## 功能

- **账号中心**：左侧平台入口（Muse / Hark / Cue / 小豆 / Dot / 自定义站点等），中间账号/会话列表；连续添加多个账号，每个账号独立代理、时区、Cookie/登录态；点击账号进入对应 AI 的原生网页界面。0.9.1 起每个账号还会自动获得独立的 CPU/内存/屏幕/WebGL/Canvas 指纹。
- **指挥中心**：任务提交、DSH 真实执行、实时日志、审批、取消、重试、产物下载、Agent 状态、会话历史。
- **DSH ACP**：通过官方 Agent Client Protocol（stdio JSON-RPC）驱动 DSH；每个任务独立进程、会话、工作区；会话可持久化恢复。
- **凭证保险库**：Windows DPAPI / Linux AES-256-GCM，SQLite 只存密文，接口不回显；日志、事件、审计统一脱敏。
- **审批与安全**：默认人工审批；工作区白名单校验；下载防目录穿越；每任务独立子进程，不触碰你正在使用的 DSH GUI 会话。
- **多端互通**：桌面端、手机端连接同一 VPS；任务、审批、产物共享。叠号 Android 版还支持用叠号原生的多端加密同步，把桌面端账号和登录态传给手机；账号原生网页的登录态保存在各自设备的隔离配置中，不上传 VPS。
- **通知汇总**：设置 → 消息提醒 可配置 Telegram 机器人（Bot Token / Chat ID / 可选 API 地址与 HTTP 代理）；AI 回复以「我是 账号名」开头转发，长消息自动拆分；可按平台分组逐账号选择是否转发。Muse / Hark 支持后台轮询，即使对话框未打开也会通知。
- **自定义保活**：设置 → 智能与保活 可按账号勾选要后台保活的账号；列表按平台分组、顺序跟随首页；未勾选的账号不再自动预热，已勾选的不会被空闲回收；全局保活窗口上限仍生效。后台轮询与通知不受影响。
- **上游合并**：已合并叠号 v0.9.12 更新（v0.9.8–v0.9.12：跨端稳定性、画布工作流、MCP、协议审批与群聊视频接力、设置页重构与全量英文翻译、Windows 代理与卡顿修复等），并保留全部定制功能。
- **应用内更新**：更新检测已改为本仓库的 Releases，只提示并安装定制版更新，不会再引导安装官方叠号版本。

## 下载

| 客户端 | 文件 |
| --- | --- |
| Windows 桌面端（基于叠号代码） | `release/MCC-Command-Center-0.9.18-x64-setup.exe` |
| Windows 便携版 | `release/MCC-Command-Center-0.9.18-x64-portable.exe` |
| Android 叠号版（账号中心 + 指挥中心，arm64） | GitHub Releases：`Diehao-MCC-0.9.18-android-arm64-release.apk` |
| Android 指挥中心轻量版 | `release/MCC-Command-Center.apk` |

首次使用在桌面端「指挥中心」标签页填写服务器地址和配对令牌；手机端连点屏幕右上角三次填写同样的地址和令牌。服务器地址与令牌由你在自己的 VPS 上生成，不随仓库发布。

## 架构

```text
桌面端（基于叠号代码，Tauri）
  ├─ 账号中心：平台入口 / 账号列表 / 独立 WebView2 / 代理 / 时区 / Cookie / 原生网页
  └─ 「指挥中心」标签页 iframe ─┐
                               ├── HTTP/HTTPS ── nginx ── 127.0.0.1:47321
Android APK (WebView) ─────────┘                             │
Android 叠号版（账号中心 + 指挥中心）─ 同一控制面 / 叠号多端同步 ─┘
                                                              ▼
                                                  控制面 Node + SQLite
                                                              │
                                                              ▼
                                                   dsh acp（每任务一个子进程）
                                                              │
                                                              ▼
                                                   DSH 会话 / 模型 API / 工作区
```

## 快速开始

### 1. VPS 服务端

环境：Debian/Ubuntu、约 2 GB 内存、Node.js 24+、DSH。部署脚本会自动安装 Node/DSH/nginx/systemd，并在内存不足时添加 2 GB swap：

```bash
# 把 deploy/ 和 src/、public/ 等上传到服务器后
sudo bash deploy/install-vps.sh
```

详细步骤、HTTPS、令牌生成、运维与边界见 [deploy/README.md](deploy/README.md)；方案说明见 [docs/06-VPS部署与互通方案.md](docs/06-VPS部署与互通方案.md)。

启动后默认监听 `127.0.0.1:47321`，由 nginx 对外提供 HTTP/HTTPS。请通过 `/etc/mcc/mcc.env` 配置 `MCC_TOKEN` 和 `DEEPSEEK_API_KEY`（或你的模型 provider 密钥），不要把密钥提交到仓库。

### 2. 桌面端

安装 `release/MCC-Command-Center-0.9.18-x64-setup.exe`。账号中心沿用叠号操作方式：左侧平台、中间账号、`+` 添加账号（独立代理/时区/Cookie，创建并打开）。0.9.15 起每个账号按机器档位生成屏幕、CPU、内存、GPU、语言和 Canvas/WebGL/音频指纹。0.9.16 起会话列表提供「团队分组」视图：按现有团队/群聊展开成员账号，未分组账号集中在底部，可在团队视图直接新建或编辑团队；0.9.17 起列表顶部「清未读」只清除未读数字、不删除消息，桌面输入框自动加高，群聊工具栏新增「禁言」模式（被禁言成员仅在 @ 或手动指定接收时发言）。0.9.18 起安卓端可在 App 内「我 → 检查更新 → 立即下载并更新」完成下载、校验并调起系统安装器覆盖安装，无需再手动去 GitHub 下载 APK。顶部「指挥中心」标签页首次打开时填 VPS 地址与配对令牌。通知汇总在「设置 → 消息提醒」里配置；保活账号在「设置 → 智能与保活」里选择。

### 3. 手机端

**只使用指挥中心**：安装 `release/MCC-Command-Center.apk`。连点右上角三次 → 填服务器地址与配对令牌 → 保存并重新加载。

**手机上也要管理 AI 账号**：安装 GitHub Releases 里的 `Diehao-MCC-0.9.18-android-arm64-release.apk`（叠号 Android 版）。它在叠号移动端账号中心的基础上增加底部「指挥」标签：

- 先用桌面端「多端加密同步」→「开启共享」二维码，手机端「我的 → 多端加密同步 → 扫码直接同步」把账号和 Cookie 传过去；
- 底部「指挥」→ 连接设置 → 填控制面地址和配对令牌；
- 详细说明见 [docs/10-安卓版说明.md](docs/10-安卓版说明.md)。

### 4. 本地开发（控制面）

环境：Windows 10/11 或 Linux，Node.js **24+**（使用内置 `node:sqlite`、`http`，零 npm 依赖），本机已安装 DSH。

```powershell
node src\server.js
# 或
scripts\start.cmd
```

打开 `http://127.0.0.1:47321`。默认只监听回环地址。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MCC_PORT` | `47321` | 端口 |
| `MCC_HOST` | `127.0.0.1` | 绑定地址；非回环会自动生成并要求 Token |
| `MCC_TOKEN` | 无 | 非回环或需要认证时的 Bearer Token |
| `MCC_DATA_DIR` | `./data` | SQLite 数据目录 |
| `MCC_WORKSPACE` | `./workspace` | 工作区根目录（任务默认在 `workspace/tasks/<taskId>`） |
| `MCC_DSH_PATH` | `dsh` | DSH CLI 路径；Windows 若未加入 PATH，请指向 `dsh.cmd` |
| `MCC_DEFAULT_PROVIDER` / `MCC_DEFAULT_MODEL` | 见 `src/db.js` | 新库默认模型 |
| `MCC_VAULT_KEY` | 无 | Linux 凭证加密密钥（32 字节 base64）；不设则用 `data/vault.key` |

## 构建

### 桌面端（基于叠号代码）

要求：Node.js 20+、Rust（Tauri 2 支持的版本）、Windows 上建议 MSVC；没有 MSVC 时可用 Rust GNU + MinGW（见 [docs/07](docs/07-叠号代码集成说明.md)）。

```powershell
cd app
npm ci
npm run build
node scripts\fetch-sing-box.mjs --targets x86_64-pc-windows-msvc
copy src-tauri\binaries\sing-box-x86_64-pc-windows-msvc.exe src-tauri\binaries\sing-box-x86_64-pc-windows-gnu.exe
npm run tauri -- build --config src-tauri/tauri.desktop.conf.json
```

### Android APK

需要 JDK 17、Android SDK（platform 35、build-tools 35）和 MinGW-w64；可用 `MCC_ANDROID_TC` 指向工具链目录，或在项目下放 `toolchain/`。

```powershell
powershell -ExecutionPolicy Bypass -File mobile\android\build-apk.ps1 -Url "http://YOUR_SERVER/" -Token ""
```

APK 使用本地 keystore 签名；keystore 不提交到仓库，首次构建会自动生成一个本地签名密钥（正式发布请固定保存自己的 keystore）。

### 备选 Electron 客户端

```powershell
npm install
npm run build:desktop
```

## 测试

```powershell
node --test tests/unit.test.js tests/api.test.js        # 单元 + API（不调用模型）
node --test tests/dsh.e2e.test.js                       # 真实 DSH：创建 Python 文件并运行 unittest
$env:MCC_RUN_APPROVAL_E2E='1'; $env:MCC_RUN_CANCEL_E2E='1'
node --test tests/approval.e2e.test.js tests/cancel.e2e.test.js
```

端到端测试需要本机可用的 DSH（默认 `dsh`，可用 `MCC_DSH_PATH` 指定）。

## 安全设计

- 默认只监听回环；非回环需 Token（`Authorization: Bearer` 或 SSE `?token=`）。
- 凭证：Windows DPAPI（CurrentUser）；Linux AES-256-GCM（密钥文件 0600 或 `MCC_VAULT_KEY`）；SQLite 中只有密文。
- 事件/审计/SSE 内容经 `redact()`（`sk-…`、Bearer、api_key/token/password/secret/cookie/authorization、JWT、GitHub token）。
- 任务工作区必须在允许根目录内（拒绝 `..` 与符号链接逃逸）；下载同样校验。
- 默认 `ask` 审批；`auto` 需在提交任务时显式选择，并写入审计。
- 每任务独立 DSH 子进程，不连接/不终止用户正在使用的 GUI 会话。
- Telegram Bot Token / Chat ID 仅保存在本机设置，不写入仓库或同步包；发布构建不包含个人账号名、服务器地址或 Bot 标识。
- 保活账号选择仅保存在本机设置，不随仓库或同步包上传。

## 文档

- [01 · 现有项目复用评估](docs/01-现有项目复用评估.md)
- [02 · 平台接入能力矩阵](docs/02-平台接入能力矩阵.md)
- [03 · 目标架构设计](docs/03-目标架构设计.md)
- [04 · 风险清单](docs/04-风险清单.md)
- [05 · 阶段交付报告](docs/05-阶段交付报告.md)
- [06 · VPS 部署与互通方案](docs/06-VPS部署与互通方案.md)
- [07 · 叠号代码集成说明](docs/07-叠号代码集成说明.md)
- [08 · 独立仓库说明](docs/08-新仓库说明.md)
- [09 · 每账号独立浏览器指纹说明](docs/09-指纹隔离说明.md)
- [10 · 安卓版：叠号账号中心 + 指挥中心](docs/10-安卓版说明.md)

## 已知边界

- DSH 无暂停：取消是 `session/cancel` + `session/close`。
- 不能附着到正在运行的 DSH GUI 会话，只能恢复持久会话；不会接管/终止现有会话。
- ACP 不支持附加目录 / client 文件系统/终端 / elicitation；工作区即 cwd，人工交互用审批卡片。
- 账号中心里的平台协议（Muse/Hark/Cue 等）源自叠号，属非官方实现，存在条款与稳定性风险。
- 单用户/小团队假设：远程访问请配置强 Token 与 HTTPS，不要直接暴露到公网。
- 手机端不共享桌面端的账号 Cookie；账号原生网页登录态保留在桌面端。

## 许可证

- 本项目代码：MIT License，见 [LICENSE](LICENSE)。
- 桌面端账号中心代码来自叠号，Apache License 2.0，见 `app/LICENSE` 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- “叠号”名称与图标属于原项目；本项目与其无隶属关系。
