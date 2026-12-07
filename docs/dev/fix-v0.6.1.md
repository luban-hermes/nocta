# v0.6.1 开发记录：内网抓取开关 / 白名单 + 抓取代理（backlog 27）

分支 `fix/v0.6.1`（基于 main 2fa003a = v0.6.0）。推送只用 `work/gh_push.py`（`BRANCH=fix/v0.6.1`）。

## 需求
- 图标 / 标题 / 封面抓取以前一律拒绝内网地址；新增「允许抓取内网地址」开关（默认关）+「内网白名单」（IP、CIDR、域名、`*.lan` 通配）。
- 只有管理员触发的抓取（后台添加/编辑/刷新图标、AI 助手工具、导入后台补全）可用内网；`safeFetch` 默认仍只允许公网。
- 云元数据地址 169.254.169.254 / fd00:ec2::254 即使开关打开也拒绝，只有白名单里写了精确 IP 才放行。重定向每一跳都检查。
- 「抓取代理」：http/https/socks5/socks5h，可带 user:pass；模式 关闭 / 全部走代理 / 直连失败后走代理。内网/白名单目标永远直连。
- 代理密码按密钥处理（加密存储、前端只显示掩码、不进备份）。

## 进度
| 项 | 状态 |
|---|---|
| 同步本地到 GitHub main 2fa003a | ✅ |
| `src/lib/netpolicy.ts`（纯函数：白名单解析/匹配、内网判断、决策、代理 URL） | ✅ |
| `src/lib/ssrf.ts` 改用 undici fetch + 代理 dispatcher（ProxyAgent / fetch-socks），`adminFetch` | ✅ |
| icons/metadata/covers 改用 `adminFetch` | ✅ |
| 设置项 + 系统设置「网络抓取」标签页 + `/api/settings/test-proxy` | ✅ |
| 备份带上开关/白名单/代理地址/模式（不带密码）；AI 工具 update_settings 加 allowPrivateFetch | ✅ |
| 单测 tests/netpolicy.test.ts（95/95）、集成测试 tests/fetch.e2e.ts（21/21：本机 favicon + 本机 HTTP 代理 + 本机 SOCKS5 代理） | ✅ |
| README / compose 版本 0.6.1 + 抓取/分类说明 + 代理环境变量 | ✅ |
| 构建 + 回归：next build 通过；v060 8/8、v050 12/12、reg050 30/30；真实实例上验证 设置校验 / 密码拆分+掩码 / 127.0.0.1 图标 默认拒绝→白名单放行→开关放行 / 测试按钮报错 | ✅ |
| 发布：本分支 fast-forward 合并到 main（一次推送）→ CI（构建 + amd64/arm64 smoke）→ tag v0.6.1 → Release；之后删除分支、更新演示实例 | 合并即发布，结果见 GitHub Release v0.6.1 |

## 设置项
| 设置 | 默认 | 环境变量 |
|---|---|---|
| allowPrivateFetch 允许抓取内网地址 | 关 | `ALLOW_PRIVATE_FETCH` |
| privateWhitelist 内网白名单 | 空 | `PRIVATE_FETCH_WHITELIST`（逗号/空格/换行分隔） |
| fetchProxyUrl 代理地址 | 空 | `FETCH_PROXY`（可内含 user:pass，密码自动拆出） |
| fetchProxyPassword 代理密码（密钥） | 空 | `FETCH_PROXY_PASSWORD` |
| fetchProxyMode 代理模式 off/all/fallback | off（仅设了 `FETCH_PROXY` 环境变量时默认 all） | `FETCH_PROXY_MODE` |

## 如何继续
1. `git status` 看本地改动；`npx tsc --noEmit`。
2. 测试：`npx tsx tests/netpolicy.test.ts`、`npx tsx --conditions=react-server tests/fetch.e2e.ts`。
   回归依赖：封面服务 `python3 -m http.server 3302`（目录含 c/1..12.jpg）、moto `python3 -m moto.server -p 9200`、mock AI（work/v050/mocks.sh）、测试服务器（work/v050/restart-all.sh）。
3. 推分支：`BRANCH=fix/v0.6.1 python3 ../work/gh_push.py . "msg"`（需 github-pat）。

## 实现要点
- `netpolicy.ts`：纯 TS（BigInt）解析 IPv4/IPv6/CIDR，前端也用它做白名单即时校验；`decide()` 返回是否允许 + 是否必须直连。
- `ssrf.ts`：`safeFetch` 默认 `scope:"public"`（只公网）；`adminFetch` = `scope:"admin"` 读设置。所有抓取都用 undici 的 fetch + 显式 dispatcher（直连 Agent / ProxyAgent / fetch-socks）。本地解析不到的公网域名在开了代理时交给代理（远端解析）。
- 「直连失败后走代理」：直连只用剩余超时的一半，网络错误（非 HTTP 状态码）才换代理，之后该请求的后续跳都走代理。
- 现有调用点都是管理员触发或管理员数据的后台补全，所以 icons/metadata/covers 统一改用 `adminFetch`；没有访客触发的抓取路径。
- `next.config.ts` 把 undici / fetch-socks / socks 设为 serverExternalPackages，standalone 里有这些包（纯 JS，amd64/arm64 无差别）。

## 已知限制
- socks5 与 socks5h 都由代理端解析域名（fetch-socks 发送域名），行为相同。
- 与以前一样，检查与连接之间存在 DNS 重绑定的理论窗口（未固定解析结果）。
- 「测试」只测公网目标；内网目标本来就不走代理。
