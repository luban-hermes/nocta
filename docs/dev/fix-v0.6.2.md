# v0.6.2 开发记录（backlog 28–31）

分支：`fix/v0.6.2`（基于 main 5f9456b = v0.6.1）。发布方式：分支完成后一次 fast-forward 推 main → CI（含 amd64 + arm64 smoke）→ 打 tag v0.6.2 → GitHub Release → 删分支。

## 进度

| # | 内容 | 状态 |
|---|------|------|
| 28 | 内网图标抓取（群晖 DSM 等） | ✅ 代码 + 测试 |
| 29 | 分类跳转时卡片「先下后上」出现 | ✅ 代码 + Playwright 前后对比 |
| 30 | 服务器监控「SSH 登录」模式（密码 / 私钥 + 口令） | ✅ 代码 + 测试 |
| 31 | 左上角 Logo 点击回首页 | ✅ 代码 + 测试 |
| — | 版本号 0.6.2、README / compose、backlog | ✅ |
| — | 回归：v062 11/11、v060 8/8、v050 12/12、reg050 30/30（干净测试数据） | ✅ |
| — | 推送分支 / 合并 main / CI / tag / Release / 线上实例 | ⏳ 见「当前卡点」 |

## 28 内网图标抓取

**确认的原因（本地复现）**：群晖 DSM 默认 `https://<ip>:5001`，证书是自签名（Synology Inc. CA）。服务端抓取用的 undici `Agent` 校验证书 → 握手失败 → 页面和所有图标候选都失败，最后只剩字母图标，且错误被吞掉（toast 只说「没有找到可用的图标」）。`http://<ip>:5000` 若开了「自动跳转 HTTPS」也会跳到 5001 再失败。用真实 DSM 7.3 登录页 head（相对路径 `webman/resources/images/icon_dsm_96.png?v=…`、`webman/favicon.ico?v=…`）+ 自签名 HTTPS 高端口复现：v0.6.1 抓不到，修复后拿到 96px PNG。

**推断（无法访问用户 NAS）**：其他内网服务能拿到图标，是因为它们走 http 或有受信任证书。相对路径 / 端口 / 查询串 / .ico 校验本来就正确，不是原因。

**修复**
- `ssrf.ts`：目标是内网或白名单（已经必须直连的那类）时，用不校验证书的独立 `Agent`；公网目标照旧严格校验。
- `fetchErrorReason()`：把 undici 错误翻成短中文原因（证书无法验证 / 连接被拒绝 / 超时 / 域名无法解析 / 内网未允许 → 提示去「网络抓取」开启 …），显示在「重新抓取图标」toast 和「图标地址」错误里。
- `icons.ts`：`discoverIconR` 返回原因；页面跳转到别的 origin（5000→5001）时两个 origin 的常见路径都试；补充 `/apple-touch-icon-precomposed.png`、`/favicon.png`、`/favicon.svg`；内网主机（私有 IP、.local、单标签名、解析到私有地址）不再把主机名发给 Google / DuckDuckGo 图标服务。
- `metadata.ts`：支持 `<base href>`；页面抓取错误也用短原因。
- 修改「网络抓取」设置（允许内网 / 白名单 / 代理）后，所有还没有图标的书签立即重新补抓（不用等 3 天）。
- 「上传图标」「图标地址」早已存在（书签抽屉 → 图标），未新增；图标地址现在也能用内网自签名 HTTPS 地址。

测试：`npx tsx --conditions=react-server tests/icons-lan.e2e.ts`（18 项）。

## 29 分类跳转「先下后上」

**原因（两个叠加）**
1. 左侧分类点击 = 切换筛选 + `scrollIntoView({behavior:"smooth"})`。从列表深处点击时，新列表先按「当前（很深的）滚动位置」虚拟化渲染——先出现的是新分类的下半部分，平滑滚动约 1.5 s 往上走，上面的行随视口经过才挂载。Playwright 逐帧记录：首张卡片的页面 Y 从 4983 → 4383 → … → 186，共 46 个不同滚动位置。
2. 入场动画只给「前 20 张卡片」，按序号每张延迟 30 ms。1440 宽一行 8 张，20 张只覆盖约 2.5 行，第 3 行以下没有动画、立即显示 → 视觉上下半屏先「定住」，上面两三行慢慢淡入。

**修复**
- `pickCat` / `switchTab`：先瞬间跳到列表顶部（`behavior: "instant"`），再切换列表，虚拟列表从顶部开始渲染。
- `useEntrance(geo)`：动画覆盖第一屏的所有行，延迟按行（行 × 60 ms + 行内 12 ms 涟漪），从上到下；滚动时挂载的卡片仍然不播动画。服务端渲染 / 水合阶段两边都按 900 px 计算，避免水合不一致。
- 外观不变：没有 content-visibility，悬停上浮不被裁切，网格仍左对齐。

**证据**（`work/pw062/{before,after}`，脚本 `/workspace/work/pw/v062scroll.mjs`，2000 站点 + 2000 收藏）：
- 修复前：桌面「AI 工具 / 开发」出现 7 / 4 帧「下三分之一全显示、上三分之一 < 50%」，滚动位置 46 / 45 个，约 1.6–1.85 s 才稳定；375 宽 9 帧。
- 修复后：所有场景 0 帧「先下后上」，滚动位置 1 个，上 → 中 → 下依次出现，约 0.7–0.8 s 全部显示。

## 30 服务器监控「SSH 登录」

用户选择方案 A（不用在每台服务器装东西，新指标只改夜航）。
- 依赖：`ssh2`（`serverExternalPackages`，原生加速模块可选，缺失时纯 JS）。
- 数据库：`Monitor` 新增 `mode`（agent / ssh，老数据默认 agent）、`sshAuth`、`sshPassword` / `sshKey` / `sshPassphrase`（enc:v1 加密）、`sshHostKey`（SHA256 指纹）。迁移 `20261221000000_v062_ssh_monitor`。
- `src/lib/sshmon.ts`：登录 → 执行一段 POSIX sh（`/proc/stat` 两次采样、`/proc/net/dev`、`/proc/meminfo`、`df -P -k /`、`/proc/uptime`、`/proc/loadavg`、hostname、os-release、uname -r）→ 解析；主机密钥首次信任，变化即报「主机密钥已变更」；错误翻译为短中文。
- `monitor.ts`：`createServerMonitor` 默认 ssh；`checkServerSsh` 写入与探针上报相同的字段 + Metric；`sshData` 校验私钥（口令缺失 / 错误 / 公钥误粘）并加密；调度器同时轮询 HTTP 与 SSH 服务器（遵守间隔与「允许监控内网地址」）。
- API：`POST /api/monitors`、`PATCH /api/monitors/:id`（密钥字段：不传 = 保留，`resetHostKey`）、`POST /api/monitors/:id/check`、`POST /api/monitors/ssh-test`（不保存，空字段回落到已保存凭据）。
- DTO：只告诉管理员「是否已保存」与主机指纹，从不返回密钥；备份导出时清空三项密钥（与 AI Key 同规则）。
- 界面：添加弹窗 / 监控编辑表单里「方式」（SSH 登录 / 探针推送）、「认证」（密码 / 私钥），私钥文本框 + 选择文件，口令，「测试连接」，主机密钥 +「重新信任」；SSH 监控没有凭据时打开即进入编辑表单。
- AI 助手 `add_monitor`：`mode` 默认 ssh，只接受主机 / 端口 / 用户，结果提示用户点开监控在表单里填凭据。

测试：`npx tsx --conditions=react-server tests/ssh.e2e.ts`（28 项：密码、OpenSSH ed25519/ecdsa/rsa、PEM rsa/ec、带口令、缺口令、错口令、公钥误粘、错误密码、未授权私钥、主机密钥固定 / 变更、拒绝连接、解析器）。

## 31 Logo 回首页

- 首页：点击 Logo → 回到默认视图（站点导航 · 全部）并滚到顶部（已是默认视图时平滑滚动）。
- 后台 / 登录页 / 书签小工具页：Logo 链接到 `/`（原来后台指向 `/admin`）。`aria-label="返回首页"`，`cursor:pointer`，外观不变。

## 回归（2026-12-21）

测试服务器先用 `work/v050/restart-all.sh` 重新生成（:3301 1000 档、:3403 全新、:3404 往返），依赖 moto :9200（bucket `nocta-bk`）、封面服务 :3302、mock AI :9301/:9302。顺序：reg050 → v050 → v060 → v062。

| 脚本 | 结果 |
|---|---|
| `work/pw/v062.mjs` | 11 / 11 |
| `work/pw/v060.mjs` | 8 / 8 |
| `work/pw/v050.mjs` | 12 / 12 |
| `work/pw/reg050.mjs` | 30 / 30 |

测试脚本调整（应用代码未改）：
- v062「重新信任」：先点表单里的按钮，再点自定义确认框 `.dlg` 里的「重新信任」。SSH 监控状态接受 `up` 或 `warn`（沙箱 CPU 偶尔 > 90% 会报 warn，采集本身成功）。
- v050 `assistant_existing_behaviours`：v0.6.2 起 AI 添加服务器默认 SSH 登录模式 → 结果卡片是 `items`（不再是探针安装卡），断言改为 `items` + `mode: "ssh"`。这是第 30 项的预期变化。
- reg050 拖动测试：按名字找「开发」分类时限定 `kind = site`（导入书签后会多出同名的收藏分类）。
- 注意：先跑 v050 再跑 reg050 会污染 :3301（导入 4 千多条收藏 + 同名分类，后台补图标使列表在空闲时重新下载），出现 3 个假失败；按上面的顺序在干净数据上全部通过。

## 如何继续

1. PAT 更新后：`BRANCH=fix/v0.6.2 python3 work/gh_push.py nocta "v0.6.2"`（shell credentials github-pat）。
2. 确认分支内容后把 main fast-forward 到分支提交（一次），等 CI（含 smoke amd64 + arm64）变绿。
3. API 打 tag v0.6.2 → 中文 Release → 校验 ghcr 0.6.2 / 0.6 / latest 同一 digest → 删分支 → 本地同步。
4. 线上实例：备份 nocta-live-data/nocta.db，安装到 nocta-live-app（保留 .bak-v0.6.1），重启 run-live.sh（:3100），复用或新开 cloudflared 隧道。
