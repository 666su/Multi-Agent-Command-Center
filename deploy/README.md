# VPS 部署说明（24 小时在线）

目标：把控制面部署到 Linux VPS，桌面端和手机 APK 都连接同一个服务器地址 + 配对令牌。任务在 VPS 上由 DSH 真实执行，不再需要在本机开 cmd/端口。

## 1. 2 GB 内存可行性

| 组件 | 估算内存 |
| --- | --- |
| nginx（反代） | 10–20 MB |
| 控制面 Node（空闲/轻负载） | 50–90 MB |
| DSH ACP 进程（每任务一个） | 约 300–450 MB（实测 ACP 子进程约 302 MB） |
| 单个任务内的 shell/子进程 | 50–150 MB |
| 合计（1 个任务并发） | **约 0.5–0.8 GB** |

结论：**2 GB 内存可行**，前提：
- 控制面 `concurrency=1`（默认）；
- 不在这台 VPS 上跑桌面端/浏览器；
- 安装脚本会在 `MemTotal < 2.5 GB` 且无 swap 时自动加 2 GB swap；
- 不与其他重型服务争内存。

## 2. 一键部署（Debian/Ubuntu）

先把项目打包上传（在项目根目录执行）：

```powershell
tar -czf release\mcc-vps.tar.gz `
  --exclude=node_modules --exclude=dist-desktop --exclude=reference `
  --exclude=data --exclude=workspace --exclude=release `
  --exclude=mobile/android/toolchain --exclude=mobile/android/build `
  .
scp release\mcc-vps.tar.gz user@YOUR_SERVER:/tmp/
```

在 VPS 上：

```bash
sudo mkdir -p /opt/mcc-src
sudo tar -xzf /tmp/mcc-vps.tar.gz -C /opt/mcc-src
cd /opt/mcc-src
sudo bash deploy/install-vps.sh
```

脚本会：
- 安装 Node 24.22.3、DSH `0.3.0-rc.3`、nginx；
- 创建用户 `mcc`，把项目放到 `/opt/mcc`，数据放 `/var/lib/mcc`；
- 生成 `/etc/mcc/mcc.env`（含随机 `MCC_TOKEN`）；
- 安装 systemd 服务 `mcc.service`（开机自启、崩溃自动重启）；
- 配置 nginx 反向代理到 `127.0.0.1:47321`（SSE 不缓冲）；
- 必要时添加 2 GB swap；
- 兼容 npm 11 的 `allow-scripts` 策略，并把 `/opt/node-*/bin/dsh` 链接到 `/usr/local/bin/dsh`。

然后填入模型密钥并重启：

```bash
sudo nano /etc/mcc/mcc.env        # 填 DEEPSEEK_API_KEY=...
sudo systemctl restart mcc
sudo systemctl status mcc
source /etc/mcc/mcc.env && echo $MCC_TOKEN
```

访问：

```
http://YOUR_SERVER/?token=<MCC_TOKEN>
```

> 默认 Linux 使用 `deepseek-official / deepseek-v4-flash`，需要有效的 `DEEPSEEK_API_KEY`。  
> 若要用 DeepSeek Account 登录态，需要先在 VPS 上完成 DSH 登录；脚本默认不依赖它。

## 3. 手机 / 桌面连接

**桌面端**：安装 `release/MCC-Command-Center-0.9.0-x64-setup.exe`，打开顶部「指挥中心」标签页，首次填写服务器地址和配对令牌。  
**手机 APK**：安装 `release/MCC-Command-Center.apk`，连点屏幕右上角三次 → 设置 → 填「服务器地址」和「配对令牌」→ 保存并重新加载。

地址和令牌由你在自己的 VPS 上生成；仓库中的默认地址是占位符，需要在客户端设置里填写。

两端都连接同一个控制面，数据（任务、审批、产物）都在 VPS 上，所以桌面和手机天然互通。

## 4. HTTPS（强烈建议）

HTTP + token 在公网明文传输。二选一：

1. **域名 + Let's Encrypt**
   ```bash
   sudo apt-get install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d your.domain
   ```
2. **Cloudflare Tunnel（无需公网 443/域名解析）**
   ```bash
   # 安装 cloudflared，然后创建 named tunnel 并指向 http://127.0.0.1:47321
   cloudflared tunnel create mcc
   cloudflared tunnel route dns mcc mcc.your.domain
   cloudflared tunnel run mcc
   ```
   然后把桌面/手机的服务器地址改成 `https://mcc.your.domain/`。

## 5. 运维

```bash
sudo systemctl status mcc
sudo journalctl -u mcc -f
sudo systemctl restart mcc
# 数据备份
sudo tar -czf /root/mcc-backup-$(date +%F).tar.gz /var/lib/mcc /etc/mcc/mcc.env
```

- 服务重启时，运行中的任务会被标记为 `failed`（`server restarted while task was running`），可重试。
- DSH 会话持久化在 `/home/mcc/.dsh/sessions`。
- 端口 47321 只监听 `127.0.0.1`，公网只暴露 nginx 的 80/443。

## 6. 重要边界

- **任务在 VPS 上执行**，不在你本机 PC。若要在本机执行，需要另做“本机 Agent 常驻进程 + 反向连接 VPS”的方案。
- 2 GB 内存下不要同时跑多个任务；控制面默认并发 1。
- 桌面端是 Tauri 应用（基于叠号代码）；如果只连 VPS，账号原生网页的登录态仍保存在本机 WebView2 配置中，不上传服务器。
- 手机端只共享控制面（任务/审批/产物），不共享桌面端的账号 Cookie。

## 7. 可选：火山方舟（Ark）provider

仓库默认使用 `deepseek-official`。如果使用火山方舟的 `ark-` Key：

```bash
# 安装脚本首次启动后，DSH 的 acp profile 已生成
sudo cp deploy/acp-huoshan.patch.yml /home/mcc/.dsh/profiles/acp/cordis.patch.yml
sudo chown mcc:mcc /home/mcc/.dsh/profiles/acp/cordis.patch.yml
# 在 /etc/mcc/mcc.env 里设置
#   HUOSHAN_API_KEY=...
#   MCC_DEFAULT_PROVIDER=huoshan
#   MCC_DEFAULT_MODEL=deepseek-v4-1-flash-261214
sudo systemctl restart mcc
```

然后在页面「设置」中把 Provider / Model 也改为 `huoshan / deepseek-v4-1-flash-261214`，或调用：

```bash
curl -X PUT http://127.0.0.1:47321/api/settings \
  -H "Authorization: Bearer <MCC_TOKEN>" -H "Content-Type: application/json" \
  -d '{"dshProvider":"huoshan","dshModel":"deepseek-v4-1-flash-261214"}'
```
