<div align="center">

# 夜航 Nocta

**自托管的书签 · 网址导航 · 服务监控 · AI 助手 —— 一个 Docker 容器搞定。**

*A self-hosted bookmark manager, start page, uptime/server monitor and AI assistant in one container.*

[![docker](https://github.com/luban-hermes/nocta/actions/workflows/docker.yml/badge.svg)](https://github.com/luban-hermes/nocta/actions/workflows/docker.yml)
![license](https://img.shields.io/badge/license-MIT-8fa8ff)
![image](https://img.shields.io/badge/ghcr.io-luban--hermes%2Fnocta-8fa8ff)

</div>

> 📸 截图占位：`docs/screenshot-dark.png` / `docs/screenshot-light.png`（欢迎 PR 补上真实截图）

## 功能

| | |
|---|---|
| **三个视图** | 「站点导航」「收藏内容」「服务监控」，每个视图有自己的左侧分类栏（桌面端吸顶，移动端变为顶部横向吸顶分类条）；⌘K / Ctrl K 全局搜索站点、收藏和监控 |
| **粘贴即收藏** | 服务端抓取标题、描述、og:image、favicon（带超时 + SSRF 防护；默认只抓公网，可在「系统设置 → 网络抓取」允许内网地址或加白名单，也可走代理）。自动判断是**站点**还是**收藏**：网址规则 → 页面元数据（og:type、发布时间、JSON-LD）→ AI → 拿不准时归为站点；判错了右键「转为站点 / 转为收藏」。YouTube / Vimeo 走 oEmbed |
| **AI 整理** | 任何 OpenAI 兼容接口（DeepSeek、通义千问、OpenAI、Ollama…）自动生成中文摘要、标签和分类；没配 Key 时自动降级为规则分类 |
| **HTTP 监控** | 进程内调度器按间隔检查状态码、响应时间、SSL 证书剩余天数；24 小时可用性条、响应时间曲线、状态变化记录、慢响应 / 证书将过期告警 |
| **服务器监控** | 两种方式：**SSH 登录**（默认，v0.6.2）—— 夜航用密码或私钥登录服务器，读取 `/proc` 与 `df`，服务器上什么都不用装；**探针推送** —— 只依赖 bash + curl 的推送脚本。SSH 登录也支持 **Windows**（OpenSSH，v0.6.3 起自动识别并用 PowerShell 采集）。都采集 CPU / 内存 / 磁盘 / 网络 / 负载（Windows 无）/ 运行时间。可直接粘贴 `ssh root@203.0.113.50 -p 2222` 添加 |
| **AI 助手** | 左下角浮动按钮。用一句话操作整个夜航：搜索、添加 / 修改 / 删除 / 移动 / 置顶书签、备用链接、分类管理、HTTP 与服务器监控、查询监控状态、导入（把书签 HTML 拖进对话框）/ 导出书签、立即备份 / 备份列表 / 恢复、书签小工具、常用设置、网页摘要。支持 OpenAI 兼容的 function calling，不支持的服务商自动改用 JSON 模式，没配 AI 时用内置规则。删除、恢复、批量导入、改设置等操作先在对话里弹确认卡片；访客只能搜索 |
| **导入 / 导出** | 导入 Chrome / Edge / Firefox / Safari 导出的书签 HTML：文件夹 → 分类（多层取最后两层，如「开发/前端」），按规范化网址去重，先预览再导入，可选 AI 区分站点和收藏；几千条也是秒级。导出为标准书签 HTML（「站点导航」「收藏内容」→ 每个分类一个文件夹），任何浏览器都能导入，再导回夜航不会重复 |
| **书签小工具** | 「系统设置 → 导入导出」里把「存到夜航」拖到浏览器书签栏，在任意网页点一下即可存为站点或收藏（未登录时先登录再回来） |
| **后台** | 首次打开进入「初始化向导」设置管理员密码；分类拖动排序、书签管理（自定义下拉框、批量移动）、**系统设置**（AI、公开访问、监控、时区、密码，保存即生效，敏感项加密存储） |
| **封面** | 收藏内容的封面图同样缓存到数据卷（≤ 3 MB，校验图片类型与内容），按文件名长期缓存；抓取失败时退回原图地址；包含在备份里 |
| **图标** | 服务端抓取并缓存站点图标到数据卷（apple-touch-icon → manifest → `<link rel=icon>` 最大尺寸（含内联 `data:` 图标） → `/favicon.ico` → 公共图标服务兜底；地址只返回 JSON 的自托管服务会去读它的网页界面，同一 IP 不同端口各存各的图标），不再热链；可上传图片 / 填图片地址（http(s) 或 `data:image/…`）/ 一键重新抓取；单色 `currentColor` SVG 图标随主题着色 |
| **整理** | 卡片右键（手机长按）菜单：打开、新标签打开、编辑、置顶、移动到分类、复制链接、重新抓取图标、删除；站点、收藏、分类都能像手机桌面一样拖动排序 |
| **多链接站点** | 一个站点可有主链接 + 多个备用链接（如国内 / 海外线路）；在你的浏览器里检测哪个能打开，主链接打不开时左键自动打开可用的备用链接；右键「打开」列出全部链接和在线状态 |
| **S3 备份** | 设置 + 全部书签 / 分类 / 监控及历史 + 图标，备份到任意 S3 兼容存储（AWS S3 / Cloudflare R2 / MinIO / B2…）；手动或每天 / 每周定时、保留份数、一键恢复（恢复前自动再备份一次） |
| **体验** | 深空配色 + 真实星空 Canvas（星等分布、淡银河、偶发流星，DPR 上限 1.5，标签页隐藏时暂停）；明暗主题；动画只用 transform / opacity；移动端点击区域 ≥ 44px，375px 宽无横向滚动 |

## 快速开始（Docker）

只需要端口和数据卷，**不需要任何环境变量**：

```bash
docker run -d --name nocta \
  -p 3000:3000 \
  -v $(pwd)/data:/app/data \
  --restart unless-stopped \
  ghcr.io/luban-hermes/nocta:latest
```

打开 <http://localhost:3000>，首次访问会进入**初始化向导**：输入**初始化码**并设置管理员密码（可顺便选择是否允许访客浏览）。初始化码在容器第一次启动时打印到日志里，用来防止别人抢先初始化公网上的新实例：

```bash
docker logs nocta 2>&1 | grep "setup code"
#   夜航 Nocta 初始化码 / setup code:  K7QD-M4XP
```

（还没初始化时，每次启动都会生成新的初始化码，以最新一条日志为准；已经设置过密码的实例不会再出现。）之后 AI、公开访问、监控、时区、S3 备份都在「夜航后台 → 系统设置」里配置，保存后立即生效。

数据都在 `./data` 里：`nocta.db`（SQLite）、`icons/`（缓存的站点图标）、`covers/`（缓存的封面图）、`secret.key`（首次启动自动生成的加密密钥，用于加密 AI Key、S3 Secret 等敏感设置——**请和数据库一起备份，丢失后需要重新填写这些密钥**）。

### docker compose

`docker-compose.yml`：

```yaml
services:
  nocta:
    image: ghcr.io/luban-hermes/nocta:latest   # 或固定版本：ghcr.io/luban-hermes/nocta:0.6.4
    # build: .            # or build locally from source
    container_name: nocta
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
    # Nothing else is needed: open http://localhost:3000, enter the setup code from `docker compose logs nocta`,
    # set the admin password, then configure AI / public access / monitoring / S3 backups in 夜航后台 → 系统设置.
    # Optional overrides (see README → 环境变量):
    # environment:
    #   TZ: Asia/Shanghai
    #   COOKIE_SECURE: "true"
```

```bash
docker compose up -d
docker compose logs nocta | grep "setup code"   # 初始化码
```

或者直接下载：`curl -fsSL https://raw.githubusercontent.com/luban-hermes/nocta/main/docker-compose.yml -o docker-compose.yml`。

### 镜像标签

| 标签 | 含义 |
|---|---|
| `latest` | main 分支最新构建 |
| `0.6.4`、`0.6.3` … | 某个发布版本（不会再变） |
| `0.6`、`0.5` … | 该小版本线的最新补丁版本 |
| `sha-xxxxxxx` | 某次提交的构建 |

升级：`docker compose pull && docker compose up -d`（或 `docker pull` 后重建容器）。数据库迁移在启动时自动执行，登录状态保留。

镜像支持 `linux/amd64` 与 `linux/arm64`（树莓派、Apple Silicon、ARM 云主机）。容器以非 root 用户运行，启动时自动执行 `prisma migrate deploy`。

> 放在 HTTPS 反向代理（Caddy / Nginx / Traefik / Cloudflare Tunnel）后面时，请确保代理传递 `X-Forwarded-Proto`，或设置 `COOKIE_SECURE=true`。直接用 `http://局域网IP:3000` 访问时 Cookie 不带 `Secure`，登录照常可用。
>
> 初始化向导只在还没有管理员密码时开放，并且必须输入容器日志里的初始化码。若用 `--user` 指定 uid 运行，请先让 `./data` 归该 uid 所有。

### 忘记管理员密码

用 `-e NOCTA_RESET_PASSWORD=1` 启动一次容器，打开页面会重新进入初始化向导（初始化码见这次启动的日志）；设置好新密码后去掉这个变量再重启。数据不受影响。

### S3 备份

「系统设置 → 备份到 S3」：填写 Endpoint（AWS 留空）、Region、Bucket、Access Key、Secret Key、路径前缀，点「测试连接」（会验证列举 + 写入 + 删除权限）后保存。

- 备份内容：系统设置（**不含** 管理员密码、AI Key、S3 密钥、代理密码）+ 全部站点、收藏、分类、监控与监控历史 + 图标与封面文件，gzip 压缩的 JSON，文件名 `nocta-backup-YYYYMMDD-HHMMSS.json.gz`。
- 自动备份：每天或每周一的指定整点（按设置里的时区），超出「保留份数」的旧备份自动删除。
- 恢复：在备份列表点「恢复」，会先把当前数据再备份一份（`…-pre-restore.json.gz`），然后用所选备份整体替换数据。
- 下载：备份列表旁的「下载」直接把同格式的 `.json.gz` 下载到本机（不需要配置 S3；边生成边下载，数据量大时也不占多少内存）。

| 服务 | Endpoint | Region | Path-style |
|---|---|---|---|
| AWS S3 | 留空 | 你的区域，如 `us-east-1` | 关 |
| Cloudflare R2 | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` | `auto` | 开 |
| MinIO | `http://<ip>:9000` | `us-east-1` | 开 |
| Backblaze B2 | `https://s3.<region>.backblazeb2.com` | 如 `us-west-004` | 开 |

## 环境变量（全部可选）

所有业务配置都在后台「系统设置」里。下面这些变量仍然被识别，方便老的 compose 文件平滑升级：**设置页里从未保存过的项会以环境变量为默认值**（设置页会标注「环境变量」），一旦在设置页保存，就以数据库中的值为准。

| 变量 | 说明 |
|---|---|
| `ADMIN_PASSWORD` | 旧版登录密码。没有在向导 / 设置里设过密码时仍可用它登录；设置新密码后不再使用 |
| `PUBLIC_MODE` / `PUBLIC_MONITORS` | 访客可浏览导航 / 可见监控 的默认值 |
| `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` | AI 配置的默认值 |
| `MONITOR_SCHEDULER` / `MONITOR_RETENTION_DAYS` / `ALLOW_PRIVATE_MONITORS` | 监控配置的默认值 |
| `ALLOW_PRIVATE_FETCH` | 允许抓取内网地址（图标 / 标题 / 封面）的默认值，默认 `false` |
| `PRIVATE_FETCH_WHITELIST` | 内网白名单默认值：IP、CIDR（IPv4/IPv6）、域名或 `*.lan` 这类通配，逗号或空格分隔；命中即放行，即使开关关闭 |
| `FETCH_PROXY` | 抓取代理，如 `http://user:pass@10.0.0.2:3128`、`socks5://127.0.0.1:1080`、`socks5h://…`；密码会被拆出加密保存 |
| `FETCH_PROXY_PASSWORD` | 代理密码（也可直接写在 `FETCH_PROXY` 里） |
| `FETCH_PROXY_MODE` | `off` / `all`（全部走代理）/ `fallback`（直连失败后走代理）；设置了 `FETCH_PROXY` 而未设此项时为 `all` |
| `TZ` | 时区默认值（也影响服务端日志） |
| `SESSION_SECRET` | 会话签名密钥；不设时自动生成并加密保存在数据库 |
| `NOCTA_RESET_PASSWORD` | 设为 `1` 启动一次即可清除管理员密码、重新初始化 |
| `COOKIE_SECURE` | 强制 Cookie `Secure` 标记（默认按 `X-Forwarded-Proto` 自动判断） |
| `DATABASE_URL` | SQLite 文件路径，默认 `file:/app/data/nocta.db` |
| `PORT` | 监听端口，默认 `3000`（健康检查跟随此值） |

## 服务器监控

### SSH 登录（默认）

1. 「+ 添加 → 服务器」粘贴 `ssh root@203.0.113.50 -p 2222`，方式选「SSH 登录」，认证选「密码」或「私钥」（OpenSSH / PEM 格式的 RSA、ECDSA、Ed25519，可带口令），可先点「测试连接」。
2. 夜航按检查间隔登录并执行一段纯 POSIX `sh`（读 `/proc/stat`、`/proc/meminfo`、`/proc/net/dev`、`/proc/uptime`、`/proc/loadavg`、`df -P`），新增指标只需升级夜航，服务器上不装任何东西。建议用一个只读的普通用户。
- 密码 / 私钥 / 口令用 `secret.key` 加密保存，界面只显示「已保存」，**不进备份**（恢复到新实例后需重新填写）。
- 主机密钥首次连接时记住（SHA256 指纹），之后变化会报「主机密钥已变更」并停止采集；确认无误后在表单里点「重新信任」。
- 遵循「允许监控内网地址」设置（默认允许）；关闭后内网主机会被拒绝。
- AI 助手可以创建 SSH 监控，但不会在对话里索取或接收密码 / 私钥，创建后在监控表单里填写。

### 探针推送

1. 「+ 添加 → 服务器」方式选「探针推送」（只记录主机、端口、用户，不需要密码）。
2. 夜航会给出一行安装命令（每台服务器一个独立令牌），登录服务器执行：

```bash
curl -fsSL https://nav.example.com/api/agent/script | sudo bash -s -- install --server https://nav.example.com --token nct_xxxxxxxx
```

- 安装为 systemd 服务 `nocta-agent`（`DynamicUser`，无需 root 运行），每 30 秒上报一次；无 systemd 时后台运行。
- 只依赖 `bash`、`curl`、`awk`，读取 `/proc/stat`、`/proc/meminfo`、`/proc/net/dev`、`df`。
- 手动测试：`bash agent/nocta-agent.sh run --server URL --token TOKEN --once`
- 卸载：`sudo nocta-agent uninstall`（或 `sudo bash nocta-agent.sh uninstall`）
- 在详情抽屉里可以「重置令牌」，旧探针立即失效。

上报接口：`POST /api/agent/report`，`Authorization: Bearer <token>`，JSON 字段 `cpu, mem_total, mem_used, disk_total, disk_used, rx_rate, tx_rate, load, uptime, hostname, os, kernel`。

## 本地开发

```bash
git clone https://github.com/luban-hermes/nocta && cd nocta
echo 'DATABASE_URL=file:../data/nocta.db' > .env   # 其余配置首次打开后在「系统设置」里填
npm install
npx prisma migrate deploy       # 创建数据库
npm run db:seed                 # 可选：写入几条示例数据
npm run dev                     # http://localhost:3000
```

常用命令：`npm run build`、`npx tsc --noEmit`、`npx prisma studio`。

技术栈：Next.js 16（App Router、Turbopack、`output: "standalone"`）· TypeScript · Tailwind CSS · Framer Motion · shadcn 风格组件 · Prisma + SQLite · jose。

目录：

```
src/app            页面与 API 路由（/api/add、/api/assistant、/api/monitors、/api/agent/report …）
src/components     界面组件（星空、卡片、抽屉、⌘K、AI 助手…）
src/lib            抓取 + SSRF 防护、AI 客户端、分类规则、监控与调度器、鉴权
prisma             数据模型、迁移、示例数据
agent              nocta-agent.sh 服务器探针
```

## 路线图

- [ ] PostgreSQL 支持：把 `prisma/schema.prisma` 的 `provider` 改为 `postgresql`、`DATABASE_URL` 指向 Postgres，重新生成迁移即可（模型已按可迁移方式设计，标签用逗号字符串存储）
- [ ] pgvector 语义搜索：为收藏内容生成 embedding，⌘K 支持「上个月存的讲 React 性能的那篇」这类自然语言搜索
- [ ] 告警通知（Webhook / Telegram / 企业微信 / 邮件）
- [x] 书签 HTML 导入导出、书签小工具一键收藏（v0.5.0）
- [ ] 浏览器扩展
- [ ] 失效链接定期检测、网页快照
- [ ] TCP / Ping / 关键字监控，公开状态页

## 安全说明

- 书签抓取对每一跳重定向都做 DNS 解析，默认拒绝私有、回环、链路本地、CGNAT、IPv6 ULA 和 `.local` / `.internal` / `localhost`，限制 8 秒超时与 768KB 响应体。「允许抓取内网地址」或「内网白名单」只对管理员触发的抓取生效（后台添加 / 编辑 / 刷新图标、AI 助手工具、导入后的补全）；云元数据地址 `169.254.169.254`、`fd00:ec2::254` 始终拒绝，除非白名单里写了这个精确 IP。
- 抓取代理只用于公网目标，内网 / 白名单目标永远直连；代理密码与其他密钥一样加密保存、只返回掩码、不进备份。
- 登录接口有简单的按 IP 限速；会话为 HS256 签名的 httpOnly Cookie，30 天有效；修改密码后其他会话全部失效。
- 管理员密码以 scrypt 哈希保存；AI Key、S3 Secret 等敏感设置用 AES-256-GCM 加密保存，密钥是数据卷里自动生成的 `secret.key`（权限 600），界面和 API 只返回掩码。
- 图标和封面抓取同样走 SSRF 防护并校验图片内容；SVG 图标带 `Content-Security-Policy: sandbox` 返回，封面不接受 SVG。
- 初始化向导需要容器日志里的一次性初始化码（数据库只保存它的 SHA-256），防止公网新实例被抢先初始化；按 IP 限速。
- AI 助手的工具调用与界面使用同一套权限：访客只能搜索；删除、恢复、批量导入、修改设置必须在对话里确认；设置工具不能读写任何密钥。
- 探针只持有一个可随时重置的令牌；「SSH 登录」方式的密码 / 私钥加密保存、只写不读、不进备份，主机密钥首次信任后固定。

## License

[MIT](./LICENSE)
