# fix/v0.5.1 开发记录

> 分支：`fix/v0.5.1`（只推分支，CI 不构建镜像）。验证通过后**一次性**推到 `main`（一次 CI 构建 → 一个新镜像），再打 `v0.5.1` tag，随后删除分支。版本号 0.5.0 → 0.5.1。对应 backlog 第 24 条。

## 问题

用户反馈（2026-12-01）：Windows 上的 Chrome 弹出「1 个页面无响应」，卡死的是「夜航后台 · 夜航 Nocta」（/admin）。不是点某个固定按钮才出现，而是「用着用着就卡死了」。自己服务器上的 Docker 镜像 v0.5.0 和我们的演示实例都会出现。

## 排查

1. 用演示实例的数据副本跑 v0.5.0 standalone，Playwright 打开后台各页（概览、分类管理、书签管理、系统设置各 tab）和首页，挂机 / 轻度操作各 7 分钟以上，记录：事件循环延迟（setTimeout 探针）、长任务、JS 堆、DOM 节点数、活跃 setInterval 数、rAF / MutationObserver 回调次数、请求数。
   - 挂机期间一切平稳：堆 3.8–7.4 MB、DOM 节点不增长（后台概览 116 个）、后台 0 个 setInterval（首页 1 个，是 5 分钟一次的备用链接检测）、请求数不增长、> 200 ms 的长任务只在首次加载时出现 1 次。**不是**轮询、定时器叠加或内存增长。
2. 高强度操作脚本（反复切后台各区、书签管理滚动 / 搜索、系统设置各 tab、鼠标移动、每 5 轮切一次明暗主题）：v0.5.0 和 v0.4.1 **都在第一次切换主题后彻底卡死**（setTimeout(0) 8 秒不返回，CDP 调用全部挂起）。
3. 单独验证：登录 → /admin（或 /）→ 点右上角「切换明暗主题」→ 页面立刻无响应，v0.5.0、v0.4.1 都能稳定复现；首页同样会卡。

## 原因

`src/components/Starfield.tsx`（星空背景，首页和后台都有）：

- v0.4.1 起星空用自己的约 15 fps 时钟推进漂移动画，并在 `<html>` 上加 `sky-js` 类关掉对应的 CSS 动画（`start()` 里 `root.classList.add("sky-js")`）。
- 同一个组件用 `MutationObserver` 监听 `<html>` 的 `class`，变化时调用 `theme()` → `start()`，以便在明暗主题之间切换。
- **`classList.add()` 加一个已经存在的类时，浏览器仍然会写一次 class 属性并产生一条 mutation 记录**（实测 Chromium：对已有类 add 一次，观察者收到 1 条记录）。
- 于是：任何对 `<html class>` 的写入 → 观察者 → `theme()` → `start()` → `classList.add("sky-js")` → 又一条记录 → 观察者 → …… 无限循环。MutationObserver 回调在微任务里执行，循环永远不会让出主线程，页面完全冻结，Chrome 过一会儿弹出「页面无响应」。
- 触发条件是「有人改了 `<html>` 的 class」：页面自己只有切换明暗主题这一处；但浏览器扩展（翻译、暗色模式、广告拦截等常会给 `<html>` 加类）在任意时刻改 class 也会触发——这就解释了「没有点什么，用着用着就卡住」。打开页面后不碰 `<html class>` 就永远不会卡，所以纯挂机复现不出来。
- 影响版本：**v0.4.1 引入**（提交 00f0efb「starfield tick」），v0.5.0 原样带过来（该文件 v0.5.0 没有改动）；v0.4.0 及更早没有这段代码，不受影响。

## 改动（最小修改，外观不变）

`src/components/Starfield.tsx` 的 `start()`：只在 `<html>` 上还没有 `sky-js` 时才 `add`。

```ts
if (!root.classList.contains("sky-js")) root.classList.add("sky-js");
```

这样观察者在一次外部 class 变化后最多再跑一次 `theme()`，不会再产生新的记录，循环断开。主题切换、星空暂停 / 恢复逻辑都不变。

版本号：`package.json` / `package-lock.json` 0.5.0 → 0.5.1。

## 验证

- 复现脚本（切主题 4 次，每次后测 setTimeout(0) 延迟）：v0.5.0 / v0.4.1 第 1 次就卡死；v0.5.1 后台和首页 4 次全部 0 ms，`<html>` 的类在 `sky-js light` / `sky-js dark` 间正常切换。
- 20 分钟浸泡（演示实例数据副本，v0.5.1）：见下表。
- 回归：`reg050.mjs`（1000 条种子库 + 封面服务 + S3 模拟器）与 `v050.mjs`（v0.5.0 新功能），结果见下。

SOAK_TABLE

REG_RESULTS
