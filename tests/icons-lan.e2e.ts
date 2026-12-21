/* v0.6.2 内网图标抓取测试：模拟群晖 DSM 7 登录页（自签名 HTTPS + 高端口 + 相对路径带 ?v= 的图标 + HTTP→HTTPS 跳转）。
 * run: npx tsx --conditions=react-server tests/icons-lan.e2e.ts   （需要 openssl 生成自签名证书）
 * 设置不读数据库：直接写入设置缓存（globalThis.__noctaSettings）。 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fetch as ufetch } from "undici";

const tmp = mkdtempSync(path.join(os.tmpdir(), "nocta-icons-"));
process.env.NOCTA_DATA_DIR = tmp;
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${tmp}/key.pem -out ${tmp}/cert.pem -days 30 -subj "/O=Synology Inc./CN=synology"`, { stdio: "ignore" });

const png = (w: number) => {
  const b = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(w, 20);
  return b;
};
const ico = (w: number) => {
  const b = Buffer.alloc(6 + 16 + 40);
  b.writeUInt16LE(0, 0);
  b.writeUInt16LE(1, 2);
  b.writeUInt16LE(1, 4);
  b[6] = w;
  b[7] = w;
  return b;
};

// head copied from a real DSM 7.3 login page (synoforum.com thread 15588), trimmed
const DSM_HTML = `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
<meta name="msapplication-TileImage" content="resources/images/icon_tile.png?v=4398" />
<meta name="application-name" content="NAS&nbsp;-&nbsp;Synology&nbsp;NAS" />
<link rel="apple-touch-icon" href="webman/resources/images/icon_dsm_96.png?v=40438" />
<link rel="mask-icon" href="webman/safari_pin_icon.svg" color="#0086E5" />
<link rel="icon" href="webman/favicon.ico?v=40438" />
<link rel="icon" href="webman/resources/images/icon_dsm_96.png?v=40438" sizes="96x96"/>
<link rel="icon" href="webman/resources/images/icon_dsm_64.png?v=40438" sizes="64x64"/>
<link rel="icon" href="webman/resources/images/icon_dsm_48.png?v=40438" sizes="48x48"/>
<link rel="icon" href="webman/resources/images/icon_dsm_32.png?v=40438" sizes="32x32"/>
<link rel="icon" href="webman/resources/images/icon_dsm_16.png?v=40438" sizes="16x16"/>
<title>NAS&nbsp;-&nbsp;Synology&nbsp;NAS</title>
</head><body role="application"><div id="sds-login-vue"></div><script src="webman/login/dist/dsm.login.bundle.js?v=1"></script></body></html>`;

const hits: string[] = [];
const dsm = https.createServer({ key: readFileSync(`${tmp}/key.pem`), cert: readFileSync(`${tmp}/cert.pem`) }, (req, res) => {
  hits.push(req.url!);
  const p = req.url!.split("?")[0];
  if (p === "/") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(DSM_HTML);
  const m = p.match(/^\/webman\/resources\/images\/icon_dsm_(\d+)\.png$/);
  if (m && req.url!.includes("?v=")) return res.writeHead(200, { "content-type": "image/png" }).end(png(Number(m[1])));
  if (p === "/webman/favicon.ico") return res.writeHead(200, { "content-type": "image/x-icon" }).end(ico(48));
  res.writeHead(404, { "content-type": "text/html" }).end("<html><body>404</body></html>");
});
// a bare service: no <link rel=icon>, only /favicon.ico (served as application/octet-stream)
const bare = https.createServer({ key: readFileSync(`${tmp}/key.pem`), cert: readFileSync(`${tmp}/cert.pem`) }, (req, res) => {
  if (req.url === "/favicon.ico") return res.writeHead(200, { "content-type": "application/octet-stream" }).end(ico(32));
  res.writeHead(200, { "content-type": "text/html" }).end("<html><head><title>x</title></head></html>");
});
let DSM_PORT = 0;
// DSM :5000 → https :5001 redirect
const redir = http.createServer((req, res) => res.writeHead(301, { location: `https://127.0.0.1:${DSM_PORT}${req.url}` }).end());

const listen = (s: http.Server | https.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

let fail = 0, n = 0;
const ok = (name: string, cond: unknown, extra = "") => {
  n++;
  if (!cond) {
    fail++;
    console.log(`✗ ${name} ${extra}`);
  } else console.log(`✓ ${name}`);
};

const setPolicy = (allowPrivateFetch: boolean, privateWhitelist = "") => {
  (globalThis as unknown as { __noctaSettings: unknown }).__noctaSettings = {
    s: { allowPrivateFetch, privateWhitelist, fetchProxyMode: "off", fetchProxyUrl: "", fetchProxyPassword: "" },
    src: {},
    raw: {},
  };
};

(async () => {
  DSM_PORT = await listen(dsm);
  const BARE = await listen(bare);
  const REDIR = await listen(redir);
  const { discoverIconR, fetchCustomIcon, isLanHost } = await import("../src/lib/icons");
  const { fetchErrorReason, safeFetch } = await import("../src/lib/ssrf");
  const { parseHtml } = await import("../src/lib/metadata");

  // —— root cause reproduction: plain fetch rejects the DSM self-signed certificate
  const raw = await ufetch(`https://127.0.0.1:${DSM_PORT}/`).then(() => null, (e) => e);
  ok("plain fetch rejects self-signed cert", raw, "");
  ok("reason for self-signed", fetchErrorReason(raw) === "HTTPS 证书无法验证", fetchErrorReason(raw));

  // —— relative ?v= hrefs resolve against the port
  const parsed = parseHtml(DSM_HTML, `https://192.168.1.10:5001/`);
  ok("relative icon href keeps port + query", parsed.icons?.[0]?.url === "https://192.168.1.10:5001/webman/resources/images/icon_dsm_96.png?v=40438", JSON.stringify(parsed.icons?.[0]));
  ok("<base href>", parseHtml(`<head><base href="/app/"><link rel=icon href="i.png"></head>`, "http://h:81/x").icons?.[0]?.url === "http://h:81/app/i.png");

  // —— private fetching off → clear reason
  setPolicy(false);
  let r = await discoverIconR(`https://127.0.0.1:${DSM_PORT}/`);
  ok("blocked when private fetch is off", !r.img && /内网/.test(r.reason), r.reason);

  // —— allowed → DSM icon (96px png) over self-signed HTTPS on a high port
  setPolicy(true);
  hits.length = 0;
  r = await discoverIconR(`https://127.0.0.1:${DSM_PORT}/`);
  ok("DSM icon found", r.img?.info.ext === "png" && r.img.info.w === 96, JSON.stringify({ w: r.img?.info.w, reason: r.reason }));

  // —— whitelist only (allowPrivate off) also works
  setPolicy(false, "127.0.0.1");
  r = await discoverIconR(`https://127.0.0.1:${DSM_PORT}/`);
  ok("DSM icon via whitelist", r.img?.info.w === 96, r.reason);

  // —— http :5000 → https :5001 redirect
  setPolicy(true);
  r = await discoverIconR(`http://127.0.0.1:${REDIR}/`);
  ok("DSM icon via http→https redirect", r.img?.info.w === 96, r.reason);

  // —— page declares nothing → /favicon.ico fallback (octet-stream content-type)
  r = await discoverIconR(`https://127.0.0.1:${BARE}/`);
  ok("fallback /favicon.ico", r.img?.info.ext === "ico" && r.img.info.w === 32, r.reason);

  // —— nothing listening → short reason
  const tmpSrv = http.createServer();
  const closed = await listen(tmpSrv);
  await new Promise((res) => tmpSrv.close(res));
  r = await discoverIconR(`http://127.0.0.1:${closed}/`);
  ok("refused → reason", !r.img && /拒绝/.test(r.reason), r.reason);

  // —— manual icon URL on the LAN (自签名 HTTPS)
  const f = await fetchCustomIcon("t1", `https://127.0.0.1:${DSM_PORT}/webman/favicon.ico?v=1`);
  ok("custom LAN icon URL saved", /^u_t1_.*\.ico$/.test(f) && readdirSync(path.join(tmp, "icons")).includes(f), f);
  const e = await fetchCustomIcon("t2", `https://127.0.0.1:${DSM_PORT}/nope.png`).then(() => "", (x: Error) => x.message);
  ok("custom icon error has reason", /HTTP 404/.test(e), e);

  // —— public destinations still verify TLS (self-signed cert on a "public" host via a whitelisted host name is direct;
  //    a public scope fetch of a private IP is blocked before TLS)
  const pub = await safeFetch(`https://127.0.0.1:${DSM_PORT}/`).then(() => "", (x) => fetchErrorReason(x));
  ok("public scope still blocks LAN", /内网/.test(pub), pub);

  // —— LAN detection (public icon services never see LAN names)
  ok("lan: 192.168.1.10", await isLanHost("192.168.1.10"));
  ok("lan: nas.local", await isLanHost("nas.local"));
  ok("lan: single label", await isLanHost("diskstation"));
  ok("not lan: 8.8.8.8", !(await isLanHost("8.8.8.8")));
  ok("not lan: 2001:4860::8888", !(await isLanHost("2001:4860::8888")));

  console.log(`\n${n - fail}/${n} passed`);
  for (const s of [dsm, bare, redir]) s.close();
  process.exit(fail ? 1 : 0);
})();
