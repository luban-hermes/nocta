# v0.6.4 开发记录（backlog 34）

分支：`fix/v0.6.4`（基于 main 1e5d813 = v0.6.3）。发布方式：分支完成后一次推 main → CI（含 amd64 + arm64 smoke）→ tag v0.6.4 → GitHub Release → 删分支。

## 进度

| # | 内容 | 状态 |
|---|------|------|
| 34 | 自托管的 Grafana、CLIProxyAPI（CPA）抓不到图标 / 标题 | ✅ 代码 + 单测（录制真实响应）+ 真实程序 e2e |
| — | 版本号 0.6.4（package.json、package-lock.json、README、docker-compose 固定版本示例），README 图标一行补充 | ✅ |
| — | e2e v064 10/10（真实 Grafana OSS 13.4.0 + CLIProxyAPI 8.1.35） | ✅ |
| — | 回归 reg050 30/30、v050 12/12、v060 8/8、v062 11/11、v063 8/8；单测 selfhosted 32/32、dataicon 30/30、sshwin 26/26、ssh 28/28、icons-lan 18/18、fetch 21/21、netpolicy 95/95；`npm run build`、`tsc --noEmit` | ✅ |
| — | 发布：本文件与代码一起一次推 main；CI、tag v0.6.4、GitHub Release、ghcr `0.6.4 / 0.6 / latest` 同一 digest、删除分支（结果见 GitHub Release v0.6.4） | ✅ 按发布规则执行 |

## 34 复现（沙箱里跑真实程序）

- Grafana OSS 13.4.0（官方 linux-arm64 包，`bin/grafana server`）：
  - `:3600` 普通 http；`/` → `302 /login`；`/login` 的 head 里 `<base href="/" />`，图标 `public/build/img/fav32.png`（32px）与 `public/build/img/apple-touch-icon.png`（180px），`mask-icon` 是 `public/img/grafana_mask_icon.svg`；`/favicon.ico`、`/favicon.png`、`/apple-touch-icon.png` 全部 `302 /login?redirectTo=…`（HTML）。
  - `:3601` 自签名 https + `root_url=https://grafana.lan:3601/sub/` + `serve_from_sub_path=true`：`/` → `302 https://grafana.lan:3601/sub/`（本机解析不了这个名字）。
- CLIProxyAPI 8.1.35（官方 `linux_aarch64` 包，最小配置 + `management.secret-key`）：
  - `/` 返回 JSON：`{"endpoints":[…],"message":"CLI Proxy API Server"}`，没有任何 HTML；`/favicon.ico`、`/index.html` 404（空响应）。
  - 网页界面在 `/management.html`（约 3.9 MB，head 里内联整个 JS 包），图标是 `<link rel="icon" href="data:image/svg+xml,…">`（彩色渐变 SVG），标题 `CLI Proxy API Management Center`。
- 在全新夜航实例（开启「允许抓取内网地址」，地址 127.0.0.1）里逐一添加：

| 添加方式 | v0.6.3 结果 | 原因 |
|---|---|---|
| `http://127.0.0.1:3600/`（Grafana） | ✅ 有图标 | 跳转 + `<base href>` 本来就支持 |
| `127.0.0.1:3600`（不带 http://，地址栏常见写法） | ❌ 名称「127.0.0.1:3600」、无图标、链接被存成 **https**:// | 不带协议默认补 https，Grafana 只开了 http，TLS 握手失败 |
| `http://127.0.0.1:8317/`（CPA 根地址） | ❌ 名称「127.0.0.1」、无图标 | 返回 JSON，没有 head；常见路径全 404 |
| `http://127.0.0.1:8317/management.html` | 添加时 ✅；「重新抓取图标」❌ 且**原图标被清空** | 无元数据时只读首页 `/`（JSON），读不到页面自己声明的图标；失败时把 iconFile 置空 |
| `https://127.0.0.1:3601/`（Grafana 子路径 + root_url） | ❌ 「无法解析：grafana.lan」 | 跳转到只有浏览器那边能解析的名字 |
| **同一 IP 不同端口**（Grafana :3600、CPA :8317、DSM :5001 …） | ❌ 图标互相覆盖 / 一起丢失 | 图标缓存文件名只按主机名（不含端口）计算：`h_<sha1("127.0.0.1")>.png`；后台补抓也按主机名分组，只抓其中一个地址再套给全部。CPA 根地址抓不到时，同 IP 的 Grafana 也跟着变成无图标 |

用户场景（内网 IP、多个服务同一台机器、常不带 http:// 粘贴地址）里，上面最后一行加上 CPA 根地址返回 JSON，就是「Grafana 抓不到，CPA 一样抓不到」。

## 修复

1. **图标缓存按「主机:端口」**（`icons.ts` `iconKey`）：`URL.host` 去掉 `www.`，默认端口（80 / 443）不出现在 key 里，所以公网站点文件名不变、不重抓。后台补抓的分组同样按主机:端口。
   - 升级一次性处理（`rekeyPortIcons`，启动时在补抓之前跑）：非默认端口、非自定义、文件名还是旧 key 的书签，按主机:端口分组重新抓；抓不到就保留原来的图标。已处理过的直接跳过（文件名已是新 key），所以之后每次启动几乎零开销。
2. **地址返回 JSON / 纯文本（API 根地址）**（`metadata.ts`）：同源依次试常见网页入口 `UI_PATHS = /management.html、/index.html、/ui/、/web/、/admin/、/dashboard/、/app/、/login`（并行，5 秒，读前 512 KB），取第一个是 HTML 且有标题或图标的页面（不能跳到别的源、不能是验证 / 错误页）；它的标题、图标、manifest 作为这个书签的元数据，书签地址保持用户填的根地址。
   - 名称：网页界面的标题 > JSON 里的 `title / name / app_name / application / service / product / server / message / description`（2–80 字，跳过 ok / pong / 版本号 / 网址这类）> 域名。CPA 根地址现在叫「CLI Proxy API Management Center」，没有网页时叫「CLI Proxy API Server」。
3. **重新抓取 / 后台补抓先读书签自己的页面**（`discoverIconR`）：书签是 `/management.html`、`/grafana/` 这类路径时，先读这个页面声明的图标，没有再读首页。
4. **「重新抓取图标」失败不再清空原图标**：toast 照旧显示原因（例如「连接被拒绝（端口未开放）」），原图标保留；自定义图标仍按原逻辑丢弃（用户要的就是放弃自定义）。添加 / 改地址时的行为不变。
5. **不带 http(s):// 的地址**（`bookmarks.ts` `resolveTyped`，「添加」对话框（`/api/add`）与 `POST /api/sites` 经过它）：先按 https 试；https 连不上（TLS 握手失败、连接被重置等，**不含**被网络策略拦截 / 域名无法解析）时再试 http，http 有响应就用 http 地址保存。用户明确写了 https:// 或 http:// 的永远不改。
6. **跳转到本机解析不了 / 连不上的主机名**（`ssrf.ts` 新选项 `sameHostRetry`，只用于页面元数据、图标、manifest，**不用于监控**）：跳转目标是另一个主机且无法解析或连接失败时，用同样的路径 + 查询串回到起始主机再试一次（只一次，网络策略照常检查）。Grafana 子路径 + root_url 的情况因此能取到 `/sub/login` 的图标。

界面没有改动，没有新增文案；错误仍是简短中文。

## 测试

- `npx tsx --conditions=react-server tests/selfhosted.e2e.ts`（32 项）：`tests/fixtures/` 里是从真实程序录下的响应——Grafana 13.4.0 的 `/`（302 正文）、`/login`（head 原样，body 截短）、`fav32.png`、`apple-touch-icon.png`；CLIProxyAPI 8.1.35 的 `/`（JSON）、`/management.html`（head 原样到内联 JS 包之前；测试里再填充到约 3.9 MB，确认只读前面也能取到图标）。覆盖：head 解析（`<base href>`、子路径、mask-icon 忽略、data: SVG）、JSON 标题（含跳过 ok / pong / 网址 / 版本号）、CPA 根地址取到网页标题与图标且只访问同源、`/management.html` 无元数据重抓、Grafana 根地址 180px 图标、子路径 + 不可解析 root_url（普通 safeFetch 仍报「无法解析」→ 监控行为不变；元数据 / 图标走同主机重试成功）、主机:端口 key（默认端口不变）、不带协议 → http、显式 https 不改、端口没开时保持 https。
- e2e `/workspace/work/pw/v064.mjs`（全新数据 :3406，真实 Grafana :3600 / :3601、CLIProxyAPI :8317，10/10）：

| 步骤 | 结果 |
|---|---|
| 「添加」对话框输入 `127.0.0.1:3600` → 地址存为 `http://127.0.0.1:3600/`，名称 Grafana，图标文件 `h_<sha1("127.0.0.1:3600")>.png`，字节与 Grafana 的 apple-touch-icon 完全一致 | ✅ |
| 「添加」对话框输入 `http://127.0.0.1:8317` → 名称「CLI Proxy API Management Center」，图标为 CPA 网页里的彩色 SVG（`h_<sha1("127.0.0.1:8317")>.svg`） | ✅ |
| 添加 `/management.html` → 同名同图标 | ✅ |
| `https://127.0.0.1:3601/`（root_url 指向解析不了的 grafana.lan）→ 有图标 | ✅ |
| 三个端口三个不同文件 | ✅ |
| 四个书签「重新抓取图标」都成功，且互不影响（Grafana 字节不变） | ✅ |
| 服务停掉后重抓 → toast「没有找到可用的图标：连接被拒绝（端口未开放）」，原图标保留 | ✅ |
| 深色主题首页：Grafana 图标像素 496、平均色度 190；CPA 583、色度 170（背景亮度 31） | ✅ |
| 浅色主题首页：Grafana 521 / 色度 186；CPA 579 / 色度 170（背景 250） | ✅ |
| 升级路径：把三个书签改回旧的共用文件名 `h_<sha1("127.0.0.1")>.png` 后重启 → 日志「3 host:port group(s) re-keyed」，三个书签各回到自己的文件；再次重启不再处理 | ✅ |

截图：`work/pw064/`（home-dark / home-light / grafana-* / cpa-*）。

## 回归（2026-12-21）

沙箱又被重置过：重新装了 Playwright Chromium 与系统依赖、moto（`pip --user`，:9200，bucket `nocta-bk`）、封面服务 :3302、mock AI :9301/:9302。顺序：reg050（干净数据）→ v050 → v060 → v062 → v063，测试脚本未改动：

| 脚本 | 结果 |
|---|---|
| `work/pw/reg050.mjs` | 30 / 30 |
| `work/pw/v050.mjs` | 12 / 12 |
| `work/pw/v060.mjs` | 8 / 8 |
| `work/pw/v062.mjs` | 11 / 11 |
| `work/pw/v063.mjs` | 8 / 8 |

注：reg050 第一次运行时恰好与 3 个测试服务器启动、种子数据写入同时进行，「⌘K 跳到很靠后的收藏」超时后连带 4 项失败；用 v0.6.3 的构建在同样环境下跑一遍全部通过，再用 v0.6.4 重跑 30/30，判断为负载导致的偶发，与本次改动无关。

## 已知限制

- 网页入口路径是固定的一小组常见路径；界面在其他路径（例如 `/console/`）的 API 服务仍只有 JSON 名称和默认图标——这种情况可以直接把界面地址作为书签地址，或用「图标地址」。
- 需要登录才能看到任何 HTML 的服务（反向代理的 Basic Auth、Authelia / Cloudflare Access 等前置认证）：夜航拿到的是认证页，图标与标题来自认证页。
- 反向代理子路径（`https://example.com/grafana/`）只要页面 head 正常就能取到；如果代理改写了 `<base href>` 之外的路径，需用户提供实际地址再看。
