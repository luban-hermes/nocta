# v0.6.3 开发记录（backlog 32–33）

分支：`fix/v0.6.3`（基于 main 7c0982f = v0.6.2，开工前已核对本地树与 GitHub main 完全一致）。发布方式：分支完成后一次 fast-forward 推 main → CI（含 amd64 + arm64 smoke）→ tag v0.6.3 → GitHub Release → 删分支。

## 进度

| # | 内容 | 状态 |
|---|------|------|
| 32 | `data:` 内联图标被丢弃（内网应用「ChatGPT2API」只有字母 / 地球图标）；单色 `currentColor` SVG 在深色主题下看不见 | ✅ 代码 + 单测 |
| 33 | SSH 登录监控 Windows 主机：错误提示乱码；支持 Windows（PowerShell 采集） | ✅ 代码 + 单测 + 模拟服务器 |
| — | 版本号 0.6.3、README / compose、CI smoke 检查 GBK 解码 | ✅ |
| — | e2e v063 8/8；回归 reg050 30/30、v050 12/12、v060 8/8、v062 11/11 | ✅ |
| — | 合并 main / CI / tag / Release / 线上实例 | ✅ main 1e5d813，CI 50820307641，tag + Release v0.6.3 |

## 32 data: 图标

**原因**
- 页面 head 只有 `<link rel="icon" href="data:image/svg+xml,%3Csvg%20fill%3D%22currentColor%22 … width%3D%221em%22 …%3E">`，没有 `/favicon.ico`，又是内网主机（不走 Google / DDG 兜底）。
- `metadata.ts` 的 `abs()` 只保留 http(s)，`data:` 候选在解析阶段就被过滤掉；即使留下，`icons.ts` 的 `fetchImageR` → `safeFetch` 也会拒绝非 http(s)。最终没有任何候选成功 → 只剩默认图标。
- 第二个问题：这个 SVG 用 `fill="currentColor"`，通过 `<img>` 显示时 currentColor = 黑色，深色主题下几乎看不见。

**修复**
- `icons.ts` 新增 `decodeDataIcon()`：本地解码，**从不联网、从不进 safeFetch**。只接受图片类型（svg+xml / png / x-icon / vnd.microsoft.icon / jpeg / gif / webp），支持 base64 与百分号编码（多余的 `%` 原样保留），上限与网络图标相同（1 MB），解码后仍走 `sniff()` 校验真实内容。`fetchImageR` 遇到 `data:` 直接走它，所以页面声明、manifest、「图标地址」都适用。
- `metadata.ts`：保留 `data:image/…` 的 `<link rel=icon>`（非图片类型、超大的丢弃）；`data:image/svg…` 评分 400（与 .svg 同级），栅格按 sizes。`favicon` 字段（存数据库）不存 data:，取第一个真实 URL，否则 `/favicon.ico`。
- 「图标地址」也接受 `data:image/…`（不记录到 favicon 字段）。
- SVG 宽高是 `1em` 不影响：`sniff()` 对 SVG 一律按 512 计。
- **单色图标随主题**：保存 SVG 时检测 `currentColor`（保守：只有出现 currentColor 才处理）。
  - 只有 currentColor、没有其他颜色 → 文件名存为 `*.m.svg`（不需要数据库迁移）；界面 `Tile` 看到 `.m.svg` 就用 CSS `mask-image` + `background: var(--text)` 绘制（深色主题浅色、浅色主题深色），原 `<img>` 仍加载但透明，用于失败回退。
  - currentColor 与其他颜色混用 → 把 currentColor 替换为中性灰 `#8b95a7`（两种主题都看得清）。
  - 其他图标外观不变；SVG 依旧带 `Content-Security-Policy: sandbox` 返回。所有图标（站点卡片、收藏卡片、⌘K、后台列表、抽屉、AI 面板、保存小工具）都经过同一个 `Tile`。

测试：`npx tsx --conditions=react-server tests/dataicon.test.ts`（30 项：base64、换行 base64、带 charset 参数、大小写、ico、坏 base64、百分号编码、题目示例原样解码、1em → 512、`%23` 颜色、多余 `%`、text/html、无类型、SVG 类型但内容是 HTML、PNG 类型但内容是垃圾、缺逗号、超大 base64 / 百分号、单色检测 6 项、`parseHtml` 保留 data: 与评分 / favicon 字段）。
注：题目给出的示例 href 中间有省略，测试用同样结构（`fill="currentColor" fill-rule="evenodd" height="1em" style=… viewBox="0 0 24 24" width="1em"`、encodeURIComponent 编码）重建。

## 33 Windows SSH 监控

**原因**：Windows 的 OpenSSH 默认 shell 是 cmd.exe，夜航的 POSIX 采集脚本第一行 `LC_ALL=C; export LC_ALL` 就报 `'LC_ALL' 不是内部或外部命令…`；中文 Windows 的输出是 GBK（CP936），而夜航按 UTF-8 解码 → 提示变成 `'LC_ALL' ������`。

**修复**（`src/lib/sshmon.ts`）
- 输出先按字节收集，结束后统一解码：合法 UTF-8 用 UTF-8，否则 GBK（`TextDecoder('gbk')`，Node 自带 full-ICU）。已在 v0.6.2 镜像的 node（node:20-alpine，v20.20.2）上验证 `TextDecoder('gbk')` 可用；CI smoke 新增一行检查，防止以后换基础镜像时失效。
- 识别 Windows：POSIX 脚本的输出 / 错误匹配 cmd（中英文「不是内部或外部命令」/ "is not recognized as an internal or external command"）或 PowerShell（"is not recognized as the name of a cmdlet" / 「无法将…项识别为」）→ 改跑 PowerShell 采集。
- PowerShell 采集：`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <UTF-16LE base64>`（cmd 和 PowerShell 作为默认 shell 都无需转义，长度约 4 KB < 8191）。全部用 CIM（与系统语言无关，不用 Get-Counter）：
  - CPU：`Win32_PerfRawData_PerfOS_Processor`（_Total）间隔 1 秒两次采样，失败回落 `Win32_Processor.LoadPercentage`；
  - 内存：`Win32_OperatingSystem.TotalVisibleMemorySize / FreePhysicalMemory`；运行时间：`LastBootUpTime`；系统：`Caption · Version`；
  - 磁盘：系统盘（`$env:SystemDrive`，与 Linux 只看 `/` 一致）`Size / FreeSpace`；
  - 网络：`Win32_PerfRawData_Tcpip_NetworkInterface` 两次采样（排除 isatap / teredo / 6to4 / loopback）；
  - 主机名 `$env:COMPUTERNAME`；`[Console]::OutputEncoding=UTF8`，输出一行 JSON；负载为空（Windows 没有 load average）。
- 记住系统：`Monitor.sshOs`（迁移 `20261221120000_v063_ssh_os`，"linux" / "windows" / ""）。下次直接跑对应采集；记住的是 Windows 但失败时重新探测（主机可能换了系统）；改主机 / 端口时清空。
- 错误提示为简短中文：找不到 PowerShell →「Windows 上找不到 PowerShell，无法读取服务器信息」；拒绝访问 →「Windows 拒绝访问（…）」；PowerShell 无输出 →「无法读取 Windows 服务器信息（PowerShell 无输出）」；CLIXML 进度噪音会被去掉。
- 超时：会话总时限放宽 10 秒（PowerShell 首次启动较慢）。

测试
- `npx tsx --conditions=react-server tests/sshwin.e2e.ts`（26 项）：cmd.exe 的 GBK 错误字节（`'LC_ALL' 不是内部或外部命令，也不是可运行的程序 / 或批处理文件。`，CP936 编码）解码、UTF-8 / ASCII 不变、中英文 cmd / PowerShell 识别、PowerShell JSON 解析（含空值）、编码命令可还原且 < 8191；ssh2 模拟服务器三种：默认 shell 为 cmd（GBK 报错）、默认 shell 为 PowerShell（英文报错）、没有 PowerShell → 各自结果正确，记住 Windows 后只发一条命令，Windows → Linux 重新探测。
- `tests/ssh.e2e.ts` 28 项仍全部通过（Linux 路径不变）。
- PowerShell 脚本本身：在沙箱里用 PowerShell 7.4（Linux arm64）配合 `tests/sshwin-cim-stub.ps1`（模拟 Get-CimInstance 返回值）运行，输出 JSON 正确（CPU 10%、网卡排除 isatap、系统盘过滤 `DeviceID='C:'`、中文 Caption）；无 CIM 时输出全空 JSON 不报错。
- **未在真实 Windows 主机上测试**（沙箱没有 Windows）。Windows PowerShell 5.1 与 7 的差异已尽量规避（只用 5.1 也有的语法与 CIM 类）。

## e2e（Playwright，`/workspace/work/pw/v063.mjs`，全新数据 :3405）

本机 `127.0.0.1:3398` 的页面 head 与 ChatGPT2API 相同（只有内联百分号编码 SVG，没有 /favicon.ico），开启「允许抓取内网地址」：

| 步骤 | 结果 |
|---|---|
| 添加书签 → 图标保存为 `h_….m.svg`，内容与原 SVG 完全一致，`image/svg+xml` + CSP sandbox；data: 从未被当作网络请求 | ✅ |
| 「重新抓取图标」成功 | ✅ |
| 深色主题站点卡片：图标像素平均亮度 219（背景 31），近黑像素 0 | ✅ |
| 浅色主题站点卡片：图标像素平均亮度 46（背景 250） | ✅ |
| 深色主题 ⌘K 结果行：图标亮度 211（背景 45） | ✅ |
| 「图标地址」填 `data:image/svg+xml;base64,…`（彩色）→ 保存为普通 `.svg`，不写入 favicon 字段；`data:text/html` 被拒绝；重新抓取回到单色图标 | ✅ |
| 模拟 Windows（cmd.exe 默认 shell，GBK 报错）SSH 服务器：「测试连接」成功，主机 WIN-E2E；添加监控后状态 up，CPU 23.4%、内存 75%、磁盘 50%，系统「Microsoft Windows 11 专业版 · 10.0.22631」 | ✅ |
| 同一服务器错误密码 → 「认证失败（…）」，无乱码 | ✅ |

截图：`work/pw063/`（tile-dark / tile-light / cmdk-dark / win-monitor）。

## 回归（2026-12-21）

`work/v050/restart-all.sh` 重新生成测试服务器，依赖 moto :9200（bucket `nocta-bk`）、封面服务 :3302、mock AI :9301/:9302。顺序：reg050（干净数据）→ v050 → v060 → v062，全部通过，测试脚本未改动：

| 脚本 | 结果 |
|---|---|
| `work/pw/reg050.mjs` | 30 / 30 |
| `work/pw/v050.mjs` | 12 / 12 |
| `work/pw/v060.mjs` | 8 / 8 |
| `work/pw/v062.mjs` | 11 / 11 |

单元 / 集成：dataicon 30/30、sshwin 26/26、ssh 28/28、icons-lan 18/18、fetch 21/21、netpolicy 95/95。`npm run build`、`tsc --noEmit` 通过。
