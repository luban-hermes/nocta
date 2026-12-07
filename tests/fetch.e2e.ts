/* v0.6.1 抓取集成测试：本机 HTTP 服务（127.0.0.1 上的 favicon）+ 本机 HTTP 代理 + 本机 SOCKS5 代理。
 * run: npx tsx --conditions=react-server tests/fetch.e2e.ts
 * "*.invalid" 主机名在本地解析不到（相当于只有代理能到达的公网站点），两个测试代理把它指向 127.0.0.1。 */
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { parseWhitelist } from "../src/lib/netpolicy";
import { makeProxyDispatcher, safeFetch, testProxy } from "../src/lib/ssrf";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const mapHost = (h: string) => (h.endsWith(".invalid") ? "127.0.0.1" : h);
const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

let PORT = 0;
const target = http.createServer((req, res) => {
  if (req.url === "/favicon.ico") return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
  if (req.url === "/redir-private") return res.writeHead(302, { location: `http://127.0.0.1:${PORT}/favicon.ico` }).end();
  res.writeHead(404).end();
});

/* —— HTTP proxy (CONNECT + absolute-form), Basic auth user:secret —— */
const hits = { http: 0, socks: 0 };
const AUTH = "Basic " + Buffer.from("user:secret").toString("base64");
const httpProxy = http.createServer((req, res) => {
  if (req.headers["proxy-authorization"] !== AUTH) return res.writeHead(407).end();
  hits.http++;
  const u = new URL(req.url!);
  const up = http.request({ host: mapHost(u.hostname), port: u.port, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
    res.writeHead(r.statusCode!, r.headers);
    r.pipe(res);
  });
  up.on("error", () => res.writeHead(502).end());
  req.pipe(up);
});
httpProxy.on("connect", (req, sock, head) => {
  if (req.headers["proxy-authorization"] !== AUTH) return sock.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
  hits.http++;
  const [h, p] = req.url!.split(/:(?=\d+$)/);
  const up = net.connect(Number(p), mapHost(h), () => {
    sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    up.write(head);
    up.pipe(sock);
    sock.pipe(up);
  });
  up.on("error", () => sock.destroy());
  sock.on("error", () => up.destroy());
});

/* —— SOCKS5 proxy (RFC 1928/1929), user/pass user:secret —— */
const socks = net.createServer((c) => {
  let stage = 0;
  let buf = Buffer.alloc(0);
  const onData = (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (stage === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]) {
      const methods = [...buf.subarray(2, 2 + buf[1])];
      buf = buf.subarray(2 + buf[1]);
      if (!methods.includes(2)) return c.end(Buffer.from([5, 0xff]));
      c.write(Buffer.from([5, 2]));
      stage = 1;
    }
    if (stage === 1 && buf.length >= 2) {
      const ul = buf[1];
      if (buf.length < 3 + ul) return;
      const pl = buf[2 + ul];
      if (buf.length < 3 + ul + pl) return;
      const u = buf.subarray(2, 2 + ul).toString(), p = buf.subarray(3 + ul, 3 + ul + pl).toString();
      buf = buf.subarray(3 + ul + pl);
      if (u !== "user" || p !== "secret") return c.end(Buffer.from([1, 1]));
      c.write(Buffer.from([1, 0]));
      stage = 2;
    }
    if (stage === 2 && buf.length >= 7) {
      const at = buf[3];
      let host = "", off = 4;
      if (at === 1) { host = [...buf.subarray(4, 8)].join("."); off = 8; }
      else if (at === 3) { const l = buf[4]; if (buf.length < 5 + l + 2) return; host = buf.subarray(5, 5 + l).toString(); off = 5 + l; }
      else if (at === 4) { host = "::1"; off = 20; }
      if (buf.length < off + 2) return;
      const port = buf.readUInt16BE(off);
      buf = buf.subarray(off + 2);
      stage = 3;
      c.off("data", onData);
      hits.socks++;
      const up = net.connect(port, mapHost(host), () => {
        c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (buf.length) up.write(buf);
        up.pipe(c);
        c.pipe(up);
      });
      up.on("error", () => c.end(Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0])));
      c.on("error", () => up.destroy());
    }
  };
  c.on("data", onData);
});

let fail = 0, n = 0;
async function check(name: string, fn: () => Promise<unknown>, want: "ok" | "err", extra?: () => boolean) {
  n++;
  let got: "ok" | "err" = "ok", msg = "";
  try {
    const r = (await fn()) as { status?: number; buf?: Buffer; ok?: boolean } | undefined;
    if (r && "buf" in r && !(r.status === 200 && r.buf!.equals(PNG))) { got = "err"; msg = `status ${r.status}`; }
    if (r && "ok" in r && !r.ok) { got = "err"; msg = "test not ok"; }
  } catch (e) {
    got = "err";
    msg = (e as Error).message;
  }
  const pass = got === want && (!extra || extra());
  if (!pass) fail++;
  console.log(`${pass ? "✓" : "✗"} ${name} → ${got}${msg ? ` (${msg})` : ""}`);
}

(async () => {
  PORT = await listen(target);
  const HP = await listen(httpProxy);
  const SP = await listen(socks);
  const local = `http://127.0.0.1:${PORT}/favicon.ico`;
  const pub = `http://nocta-test.invalid:${PORT}/favicon.ico`;
  const off = { allowPrivate: false, whitelist: [] };
  const on = { allowPrivate: true, whitelist: [] };
  const W = (t: string) => ({ allowPrivate: false, whitelist: parseWhitelist(t).entries });
  // fresh dispatcher per use: kept-alive tunnels would otherwise hide the proxy hit count
  const all: { close(): Promise<void> }[] = [];
  const mk = (u: string, pw = "") => { const d = makeProxyDispatcher(u, pw); all.push(d); return d; };
  const D = {
    get hp() { return mk(`http://user@127.0.0.1:${HP}`, "secret"); },
    get sp() { return mk(`socks5://user:secret@127.0.0.1:${SP}`); },
    get spH() { return mk(`socks5h://user@127.0.0.1:${SP}`, "secret"); },
    get bad() { return mk(`socks5://user:wrong@127.0.0.1:${SP}`); },
  };
  const F = (url: string, net: NonNullable<Parameters<typeof safeFetch>[1]>["net"]) => () => safeFetch(url, { timeoutMs: 4000, net });

  // —— private switch / whitelist (default fetch scope = public only)
  await check("127.0.0.1 默认拒绝（未传 policy，public scope）", () => safeFetch(local, { timeoutMs: 3000, net: { policy: off, mode: "off" } }), "err");
  await check("127.0.0.1 开关打开 → 允许", F(local, { policy: on, mode: "off" }), "ok");
  await check("127.0.0.1 白名单 IP → 允许", F(local, { policy: W("127.0.0.1"), mode: "off" }), "ok");
  await check("127.0.0.1 白名单 CIDR → 允许", F(local, { policy: W("127.0.0.0/8"), mode: "off" }), "ok");
  await check("localhost 白名单主机名 → 允许", F(`http://localhost:${PORT}/favicon.ico`, { policy: W("localhost"), mode: "off" }), "ok");
  await check("127.0.0.1 白名单其他网段 → 拒绝", F(local, { policy: W("10.0.0.0/8"), mode: "off" }), "err");

  // —— proxy modes (*.invalid only reachable through the proxy)
  await check("代理关闭：解析不到 → 失败", F(pub, { policy: off, mode: "off" }), "err");
  let h0 = hits.http;
  await check("HTTP 代理 全部走代理 → 成功", F(pub, { policy: off, mode: "all", proxy: D.hp }), "ok", () => hits.http === h0 + 1);
  let s0 = hits.socks;
  await check("SOCKS5 全部走代理 → 成功", F(pub, { policy: off, mode: "all", proxy: D.sp }), "ok", () => hits.socks === s0 + 1);
  s0 = hits.socks;
  await check("SOCKS5h 全部走代理 → 成功", F(pub, { policy: off, mode: "all", proxy: D.spH }), "ok", () => hits.socks === s0 + 1);
  s0 = hits.socks;
  await check("SOCKS5 直连失败后走代理 → 成功", F(pub, { policy: off, mode: "fallback", proxy: D.sp }), "ok", () => hits.socks === s0 + 1);
  h0 = hits.http;
  await check("HTTP 代理 直连失败后走代理 → 成功", F(pub, { policy: off, mode: "fallback", proxy: D.hp }), "ok", () => hits.http === h0 + 1);
  await check("SOCKS5 密码错误 → 失败", F(pub, { policy: off, mode: "all", proxy: D.bad }), "err");
  s0 = hits.socks;
  await check("内网目标（开关打开）全部走代理模式下仍直连", F(local, { policy: on, mode: "all", proxy: D.sp }), "ok", () => hits.socks === s0);
  h0 = hits.http;
  await check("白名单目标 全部走代理模式下仍直连", F(local, { policy: W("127.0.0.1"), mode: "all", proxy: D.hp }), "ok", () => hits.http === h0);
  await check("代理返回的重定向跳到内网 → 拒绝", F(`http://nocta-test.invalid:${PORT}/redir-private`, { policy: off, mode: "all", proxy: D.sp }), "err");
  await check("重定向跳到内网（开关打开）→ 直连成功", F(`http://nocta-test.invalid:${PORT}/redir-private`, { policy: on, mode: "all", proxy: D.sp }), "ok");
  await check("代理时内网目标仍受开关限制", F(local, { policy: off, mode: "all", proxy: D.sp }), "err");

  // —— settings 「测试」 helper
  await check("testProxy socks5 → ok", () => testProxy(pub, `socks5://user@127.0.0.1:${SP}`, "secret"), "ok");
  await check("testProxy http → ok", () => testProxy(pub, `http://user:secret@127.0.0.1:${HP}`, ""), "ok");
  await check("testProxy 内网目标 → 拒绝", () => testProxy(local, `http://user:secret@127.0.0.1:${HP}`, ""), "err");

  console.log(`${n - fail}/${n} passed`);
  for (const d of all) void d.close().catch(() => {});
  target.close(); httpProxy.close(); socks.close();
  process.exit(fail ? 1 : 0);
})();
