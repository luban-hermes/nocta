/* v0.6.4 自托管应用图标 / 标题测试：用真实 Grafana OSS 13.4.0 与 CLIProxyAPI 8.1.35 录下的响应（tests/fixtures）回放。
 * run: npx tsx --conditions=react-server tests/selfhosted.e2e.ts
 * 设置不读数据库：直接写入设置缓存（globalThis.__noctaSettings）。 */
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(os.tmpdir(), "nocta-selfhosted-"));
process.env.NOCTA_DATA_DIR = tmp;
const FX = path.join(__dirname, "fixtures");
const fx = (p: string) => readFileSync(path.join(FX, p));

const GRAF_LOGIN = fx("grafana/login.html").toString("utf8");
const GRAF_ROOT = fx("grafana/root-302.html");
const FAV32 = fx("grafana/fav32.png");
const APPLE = fx("grafana/apple-touch-icon.png");
const CPA_ROOT = fx("cliproxyapi/root.json");
// the real management.html is ~3.9 MB: the <head> carries the whole JS bundle inline after the icon / title
const CPA_UI = fx("cliproxyapi/management.html").toString("utf8").replace("/* trimmed */", "/*" + "x".repeat(3_800_000) + "*/");

const hits: string[] = [];
/** Grafana as it answers on its own port (recorded from grafana-13.4.0 `bin/grafana server`) */
const grafana = (sub = "") => (req: http.IncomingMessage, res: http.ServerResponse) => {
  hits.push(`g${sub}:${req.url}`);
  const p = req.url!.split("?")[0];
  if (p === `${sub}/`) return res.writeHead(302, { "content-type": "text/html; charset=utf-8", location: `${sub}/login` }).end(GRAF_ROOT);
  if (p === `${sub}/login`) return res.writeHead(200, { "content-type": "text/html; charset=UTF-8" }).end(sub ? GRAF_LOGIN.replace('<base href="/" />', `<base href="${sub}/" />`) : GRAF_LOGIN);
  if (p === `${sub}/public/build/img/fav32.png`) return res.writeHead(200, { "content-type": "image/png" }).end(FAV32);
  if (p === `${sub}/public/build/img/apple-touch-icon.png`) return res.writeHead(200, { "content-type": "image/png" }).end(APPLE);
  if (sub && !p.startsWith(sub + "/")) return res.writeHead(302, { location: `http://grafana-nocta-test.invalid:3000${sub}/` }).end(); // root_url + serve_from_sub_path
  res.writeHead(302, { "content-type": "text/html; charset=utf-8", location: `${sub}/login?redirectTo=${encodeURIComponent(req.url!)}` }).end('<a href="/login">Found</a>.\n\n');
};
/** CLIProxyAPI: `/` is JSON, the web UI is /management.html, everything else 404 with an empty body */
const cpa = (req: http.IncomingMessage, res: http.ServerResponse) => {
  hits.push(`c:${req.url}`);
  if (req.url === "/") return res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(CPA_ROOT);
  if (req.url === "/management.html") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(CPA_UI);
  res.writeHead(404).end();
};

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

let fail = 0, n = 0;
const ok = (name: string, cond: unknown, extra = "") => {
  n++;
  if (!cond) {
    fail++;
    console.log(`✗ ${name} ${extra}`);
  } else console.log(`✓ ${name}`);
};
(globalThis as unknown as { __noctaSettings: unknown }).__noctaSettings = {
  s: { allowPrivateFetch: true, privateWhitelist: "", fetchProxyMode: "off", fetchProxyUrl: "", fetchProxyPassword: "" },
  src: {},
  raw: {},
};

(async () => {
  const servers = [http.createServer(grafana()), http.createServer(grafana("/grafana")), http.createServer(cpa)];
  const [G, GS, C] = await Promise.all(servers.map(listen));
  const { parseHtml, titleFromJson, fetchMeta } = await import("../src/lib/metadata");
  const { discoverIconR, iconKey, hostFile, monoSvg } = await import("../src/lib/icons");
  const { safeFetch, fetchErrorReason } = await import("../src/lib/ssrf");
  const { resolveTyped } = await import("../src/lib/bookmarks");

  // —— recorded heads parse as expected
  const gp = parseHtml(GRAF_LOGIN, "http://192.168.1.5:3000/login");
  ok("grafana: title", gp.title === "Grafana", gp.title);
  ok("grafana: <base href=/> + relative icons", gp.icons?.[0]?.url === "http://192.168.1.5:3000/public/build/img/apple-touch-icon.png" && gp.icons?.[1]?.url === "http://192.168.1.5:3000/public/build/img/fav32.png", JSON.stringify(gp.icons));
  ok("grafana: mask-icon ignored", !gp.icons?.some((i) => /mask/.test(i.url)));
  const gsub = parseHtml(GRAF_LOGIN.replace('<base href="/" />', '<base href="/grafana/" />'), "http://192.168.1.5:3000/grafana/login");
  ok("grafana subpath: icons under /grafana/", gsub.icons?.[0]?.url === "http://192.168.1.5:3000/grafana/public/build/img/apple-touch-icon.png", gsub.icons?.[0]?.url);
  const cp = parseHtml(fx("cliproxyapi/management.html").toString("utf8"), "http://192.168.1.5:8317/management.html");
  ok("cpa ui: title", cp.title === "CLI Proxy API Management Center", cp.title);
  ok("cpa ui: inline data: svg icon kept", cp.icons?.length === 1 && /^data:image\/svg\+xml,/.test(cp.icons[0].url), JSON.stringify(cp.icons?.map((i) => i.url.slice(0, 40))));

  // —— JSON API roots get a readable name
  ok("json title: CLIProxyAPI root", titleFromJson(CPA_ROOT.toString()) === "CLI Proxy API Server", titleFromJson(CPA_ROOT.toString()));
  ok("json title: name wins", titleFromJson('{"message":"x y z","name":"My API"}') === "My API");
  ok("json title: junk skipped", titleFromJson('{"status":"ok","message":"OK"}') === "" && titleFromJson('{"message":"pong"}') === "");
  ok("json title: url / number skipped", titleFromJson('{"title":"http://a.b/c","name":"1.2.3"}') === "");
  ok("json title: not json / array", titleFromJson("hello") === "" && titleFromJson('["a"]') === "");

  // —— CLIProxyAPI root (JSON): title + icon come from the web UI page
  hits.length = 0;
  const cm = await fetchMeta(`http://127.0.0.1:${C}/`);
  ok("cpa root: ok", cm.ok, JSON.stringify(cm).slice(0, 200));
  ok("cpa root: title from web UI", cm.title === "CLI Proxy API Management Center", cm.title);
  ok("cpa root: url stays the root", cm.url === `http://127.0.0.1:${C}/`, cm.url);
  ok("cpa root: data: icon found (head read despite 3.9 MB page)", /^data:image\/svg/.test(cm.icons?.[0]?.url ?? ""), JSON.stringify(cm.icons?.length));
  ok("cpa root: favicon field is a real URL", cm.favicon === `http://127.0.0.1:${C}/favicon.ico`, cm.favicon);
  let r = await discoverIconR(`http://127.0.0.1:${C}/`);
  ok("cpa root: icon is the UI's SVG", r.img?.info.ext === "svg", r.reason);
  ok("cpa root: colourful (not tinted as mono)", r.img && !monoSvg(r.img.buf).mono);
  ok("cpa: UI paths stay on the same origin", hits.every((h) => h.startsWith("c:")));
  // the bookmark saved as /management.html: 「重新抓取图标」 / backfill (no metadata) read that page itself
  r = await discoverIconR(`http://127.0.0.1:${C}/management.html`);
  ok("cpa /management.html without metadata", r.img?.info.ext === "svg", r.reason);

  // —— Grafana root: 302 → /login, <base href>, icons under public/build/img
  r = await discoverIconR(`http://127.0.0.1:${G}/`);
  ok("grafana root: 180px apple-touch-icon", r.img?.info.ext === "png" && r.img.info.w === 180, JSON.stringify({ w: r.img?.info.w, reason: r.reason }));
  const gm = await fetchMeta(`http://127.0.0.1:${G}/`);
  ok("grafana root: title", gm.title === "Grafana" && gm.url === `http://127.0.0.1:${G}/login`, gm.title + " " + gm.url);

  // —— Grafana behind a sub path with root_url on a name this server cannot resolve
  const raw = await safeFetch(`http://127.0.0.1:${GS}/`, { scope: "admin" }).then(() => "", (e) => fetchErrorReason(e));
  ok("sub path: plain fetch fails on the unresolvable redirect (monitors unchanged)", /无法解析/.test(raw), raw);
  r = await discoverIconR(`http://127.0.0.1:${GS}/`);
  ok("sub path: icon via same-host retry", r.img?.info.w === 180, r.reason);
  r = await discoverIconR(`http://127.0.0.1:${GS}/grafana/`);
  ok("sub path: bookmark on /grafana/", r.img?.info.w === 180, r.reason);

  // —— one IP, many ports: separate icon files (were all `h_<sha1(ip)>`)
  ok("icon key keeps a non-default port", iconKey("http://192.168.1.5:3000/") === "192.168.1.5:3000" && iconKey("http://192.168.1.5:8317/management.html") === "192.168.1.5:8317");
  ok("icon files differ per port", hostFile(iconKey("http://192.168.1.5:3000/"), "png") !== hostFile(iconKey("http://192.168.1.5:8317/"), "png"));
  ok("default ports keep the old key", iconKey("https://www.github.com/a") === "github.com" && iconKey("http://example.com:80/") === "example.com" && iconKey("https://nas.lan:443/") === "nas.lan");

  // —— typed without a scheme: https first, http when https cannot connect
  const t1 = await resolveTyped(`127.0.0.1:${G}`);
  ok("typed ip:port → http when https fails", t1?.u.protocol === "http:" && t1.meta.title === "Grafana", `${t1?.u} ${t1?.meta.title} ${t1?.meta.error}`);
  const t2 = await resolveTyped(`https://127.0.0.1:${G}/`);
  ok("explicit https is never changed", t2?.u.protocol === "https:" && !t2.meta.ok, `${t2?.u}`);
  const t3 = await resolveTyped(`127.0.0.1:${C}`);
  ok("typed cpa → http + UI title", t3?.u.toString() === `http://127.0.0.1:${C}/` && t3.meta.title === "CLI Proxy API Management Center", `${t3?.u} ${t3?.meta.title}`);
  const dead = http.createServer();
  const D = await listen(dead);
  await new Promise((res) => dead.close(res));
  const t4 = await resolveTyped(`127.0.0.1:${D}`);
  ok("nothing listening → stays https", t4?.u.protocol === "https:", `${t4?.u}`);

  console.log(`\n${n - fail}/${n} passed`);
  for (const s of servers) s.close();
  process.exit(fail ? 1 : 0);
})();
