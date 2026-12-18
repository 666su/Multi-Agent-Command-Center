# 06 · VPS 部署与桌面/手机互通方案

> 日期：2026-12-17  
> 目标：把控制面部署到 Linux VPS（约 2 GB 内存），24 小时在线；Windows 桌面端与 Android APK 都连接同一个服务器，数据互通。

## 1. 结论

2 GB 内存可以运行单任务控制面。部署前需要确认：

1. VPS 的 SSH 可登录（安全组/防火墙放行 22，或使用云厂商的浏览器终端）；
2. 目标机器上没有与 DSH 争抢内存的重型服务；
3. 已准备好模型的 API Key（或 DSH 登录态）。

部署步骤见 [deploy/README.md](../deploy/README.md)。

## 2. 2 GB 内存可行性

实测估算：

- 控制面 Node 进程：约 **50 MB**。
- DSH ACP 子进程（每任务一个）：约 **302 MB**（Windows Electron 运行时实测；Linux Node 版本预计同量级或更低）。
- 任务内 shell/子进程：约 50–150 MB。
- nginx：约 10–20 MB。

单任务并发合计约 **0.5–0.8 GB**，2 GB 内存可行。条件：

- 控制面并发保持 1（默认）；
- 不在 VPS 上跑桌面端/浏览器；
- 添加 2 GB swap（`deploy/install-vps.sh` 在内存 < 2.5 GB 且无 swap 时自动添加）；
- 不与 sing-box 等重型服务共用这台机器。

## 3. 部署架构

```text
桌面端（基于叠号代码，Tauri）──┐
  ├─ 账号中心（平台入口/账号列表/独立 WebView2/代理/时区/Cookie/原生网页）
  └─ 「指挥中心」标签页 iframe ─┐
                               ├── HTTP/HTTPS ── nginx :80/443 ── 127.0.0.1:47321
Android APK (WebView) ─────────┘                         │
                                                        ▼
                                            控制面 Node + SQLite
                                                        │
                                                        ▼
                                             dsh acp（每任务一个子进程）
                                                        │
                                                        ▼
                                             DSH 会话 / 模型 API / 工作区
```

- **桌面端**：账号管理/原生网页界面沿用叠号（账号 Cookie 与登录态保存在桌面端独立 WebView2 配置，不上传 VPS）；「指挥中心」标签页 iframe 指向 VPS 控制面。
- **手机端**：控制面 WebView 客户端，连接同一 VPS，任务/审批/产物与桌面端互通；账号原生网页的登录态仍在桌面端。
- **任务在 VPS 上执行**（DSH 在 VPS 运行），不是在本机 PC。若要在本机执行，需要另做“本机 Agent 常驻进程 + 反向连接 VPS”的方案。
- **24 小时在线**：systemd `Restart=always`，开机自启；服务重启后运行中的任务标记失败可重试，DSH 会话持久化在 `/home/mcc/.dsh/sessions`。

## 4. 部署物

| 文件 | 作用 |
| --- | --- |
| `deploy/install-vps.sh` | Debian/Ubuntu 一键安装：Node 24.22.3、DSH 0.3.0-rc.3、nginx、systemd、swap、数据目录 |
| `deploy/mcc.service` | systemd 单元（用户 `mcc`、`Restart=always`） |
| `deploy/nginx-mcc.conf` | 反向代理，SSE 不缓冲 |
| `deploy/README.md` | 操作步骤、HTTPS、运维、边界 |
| `release/MCC-Command-Center-0.9.3-x64-setup.exe` | 桌面端安装包（账号中心 + 指挥中心标签页 + 每账号独立指纹） |
| `release/MCC-Command-Center-0.9.3-x64-portable.exe` | 桌面端直接运行版 |
| `release/MCC-Command-Center.apk` | Android 客户端（包名 `com.mcc.commandcenter`） |

### 桌面端
- 安装后启动，顶部「指挥中心」标签页首次填写服务器地址 + 配对令牌。
- 菜单 `服务器 → 连接远程服务器…` / `本机模式` 仍保留在备选 Electron 客户端中。
- 账号中心：左侧平台入口、中间账号列表，`+` 添加账号（备注/代理/时区/Cookie），点击账号进入原生网页。

### 手机端
- 连点屏幕右上角三次 → 设置 → 填「服务器地址」「配对令牌」→ 保存并重新加载。
- 令牌 = VPS 上 `/etc/mcc/mcc.env` 的 `MCC_TOKEN`。
- 支持文件下载（带 Bearer 头）、文件上传选择、返回键、双击退出、系统安全区适配。

## 5. 安全

- 控制面只监听 `127.0.0.1:47321`，公网只暴露 nginx 的 80/443。
- 所有 API/SSE 需要 `MCC_TOKEN`（Bearer / `?token=` / HttpOnly Cookie）。
- 建议尽早启用 HTTPS：域名 + Let's Encrypt，或 Cloudflare Tunnel（`deploy/README.md` 有命令）。
- 凭证：VPS 上使用 AES-256-GCM（密钥文件 `/var/lib/mcc/vault.key`，权限 0600，或 `MCC_VAULT_KEY`）；Windows 本机使用 DPAPI。
- 模型密钥：放在 `/etc/mcc/mcc.env`（权限 600），不要提交到仓库。

## 6. 部署检查清单

1. 云厂商安全组/防火墙放行 22（建议只放行你的管理 IP）；如果 22 不通，使用云厂商控制台的浏览器终端检查 sshd。
2. 按 `deploy/README.md` 上传并运行安装脚本。
3. 在 `/etc/mcc/mcc.env` 填入有效的模型 Key，重启 `mcc`。
4. 用 `http://YOUR_SERVER/?token=...` 验证页面可以打开。
5. 桌面端/手机端填入同一地址与令牌。
6. 如需 HTTPS，配置域名证书或 Cloudflare Tunnel，并把客户端地址改成 `https://...`。
