import "server-only";
import { lookup } from "node:dns/promises";
import net from "node:net";

import { Agent, ProxyAgent, fetch as ufetch, type Dispatcher } from "undici";
import { socksDispatcher } from "fetch-socks";
import { decide, isPrivateAddr, parseProxyUrl, parseWhitelist, type Policy } from "./netpolicy";
import { getSettings } from "./settings";

/** true for loopback, private, link-local, CGNAT, multicast, reserved and metadata ranges */
export const isPrivateIp = (ip: string) => isPrivateAddr(ip);

export class BlockedHostError extends Error {}

const PUBLIC_ONLY: Policy = { allowPrivate: false, whitelist: [] };

/** resolve a hostname and throw when it may not be fetched under `policy` (default: public addresses only) */
export async function checkHost(hostname: string, policy: Policy = PUBLIC_ONLY, canProxy = false): Promise<{ direct: boolean }> {
  const h = hostname.replace(/^\[|\]$/g, "");
  let addrs: string[] | null = [];
  if (!net.isIP(h)) {
    try {
      addrs = (await lookup(h, { all: true, verbatim: true })).map((a) => a.address);
    } catch {
      addrs = null;
    }
  }
  const d = decide(h, addrs, policy);
  if (!d.ok) throw new BlockedHostError(d.reason);
  if (addrs === null && !canProxy) throw new BlockedHostError(`无法解析：${h}`);
  return { direct: d.direct };
}

/** resolve a hostname and throw when any of its addresses is private */
export async function assertPublicHost(hostname: string) {
  await checkHost(hostname);
}

/* ---------------- policy + proxy from the settings (v0.6.1, item 27) ---------------- */

export type FetchScope = "admin" | "public";
export type ProxyMode = "off" | "all" | "fallback";
type Net = { policy: Policy; mode: ProxyMode; proxy: Dispatcher | null };

const g = globalThis as unknown as { __noctaDirect?: Agent; __noctaProxy?: { key: string; d: Dispatcher } };
const direct = () => (g.__noctaDirect ??= new Agent({ connections: 16 }));
/** v0.6.2: private / whitelisted destinations (NAS, routers, self-hosted apps) mostly use self-signed or
 *  IP-only certificates — accept them there. Public destinations always verify TLS. */
const directLan = () => ((g as { __noctaLan?: Agent }).__noctaLan ??= new Agent({ connections: 16, connect: { rejectUnauthorized: false } }));

export function makeProxyDispatcher(url: string, password = ""): Dispatcher {
  const c = parseProxyUrl(url, password);
  if (!c) throw new Error("代理地址无效");
  if (c.protocol === "socks5" || c.protocol === "socks5h")
    return socksDispatcher({ type: 5, host: c.host, port: c.port, ...(c.username || c.password ? { userId: c.username, password: c.password } : {}) });
  const auth = c.username || c.password ? `Basic ${Buffer.from(`${c.username}:${c.password}`).toString("base64")}` : undefined;
  const host = c.host.includes(":") ? `[${c.host}]` : c.host;
  return new ProxyAgent({ uri: `${c.protocol}://${host}:${c.port}`, ...(auth ? { token: auth } : {}) });
}

async function netConf(scope: FetchScope): Promise<Net> {
  const s = await getSettings();
  const mode = (["all", "fallback"].includes(s.fetchProxyMode) ? s.fetchProxyMode : "off") as ProxyMode;
  let proxy: Dispatcher | null = null;
  if (mode !== "off" && s.fetchProxyUrl) {
    const key = `${s.fetchProxyUrl}\n${s.fetchProxyPassword}`;
    if (g.__noctaProxy?.key !== key) {
      const old = g.__noctaProxy?.d;
      g.__noctaProxy = { key, d: makeProxyDispatcher(s.fetchProxyUrl, s.fetchProxyPassword) };
      void old?.close().catch(() => {});
    }
    proxy = g.__noctaProxy.d;
  }
  const policy: Policy = scope === "admin" ? { allowPrivate: s.allowPrivateFetch, whitelist: parseWhitelist(s.privateWhitelist).entries } : PUBLIC_ONLY;
  return { policy, mode: proxy ? mode : "off", proxy };
}

export type SafeFetchOpts = {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  maxRedirects?: number;
  /** "admin" = fetch triggered by the admin (or background work on the admin's data): may reach
   *  private / whitelisted hosts per the settings. Default "public" = public addresses only. */
  scope?: FetchScope;
  /** override the settings (tests / proxy check) */
  net?: Partial<Net>;
  /** v0.6.4: when a redirect to ANOTHER host cannot be reached (an app whose configured public URL /
   *  Tailscale name does not resolve from here — e.g. Grafana root_url), retry the same path on the
   *  host the request started from (once). For page / icon discovery only, never for monitors. */
  sameHostRetry?: boolean;
};

const isNetErr = (e: unknown) => !(e instanceof BlockedHostError);

/**
 * fetch with an SSRF guard: every hop of a redirect chain is resolved and checked,
 * the whole request is bounded by `timeoutMs`, and the body is capped at `maxBytes`.
 * Public destinations may go through the fetch proxy; private / whitelisted ones always go direct.
 */
export async function safeFetch(url: string, opts: SafeFetchOpts = {}) {
  const { timeoutMs = 8000, maxBytes = 768 * 1024, maxRedirects = 5 } = opts;
  const n = opts.net;
  const conf = (n?.policy && n.mode ? { proxy: null, ...n } : { ...(await netConf(opts.scope ?? "public")), ...n }) as Net;
  if (!conf.proxy) conf.mode = "off";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  let viaProxy = conf.mode === "all";
  const start = new URL(url);
  let retried = false;
  try {
    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const u = new URL(current);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedHostError("只支持 http/https");
      let mustDirect: boolean;
      try {
        ({ direct: mustDirect } = await checkHost(u.hostname, conf.policy, conf.mode !== "off"));
      } catch (e) {
        // unresolvable redirect target → same path on the starting host (policy blocks are never retried)
        const back = opts.sameHostRetry && !retried && hop > 0 && u.host !== start.host && e instanceof BlockedHostError && /^无法解析/.test(e.message);
        if (!back) throw e;
        retried = true;
        current = start.origin + u.pathname + u.search;
        continue;
      }
      const once = async (useProxy: boolean, signal: AbortSignal) =>
        ufetch(u, {
          redirect: "manual",
          signal,
          dispatcher: useProxy ? conf.proxy! : mustDirect ? directLan() : direct(),
          headers: {
            "user-agent": "Mozilla/5.0 (compatible; NoctaBot/0.1; +https://github.com/luban-hermes/nocta)",
            accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "accept-language": "zh-CN,zh;q=0.9,en;q=0.7",
            ...opts.headers,
          },
        });
      const send = async (): Promise<Awaited<ReturnType<typeof ufetch>>> => {
        if (mustDirect || conf.mode === "off") return once(false, ctrl.signal);
        if (viaProxy) return once(true, ctrl.signal);
        // fallback mode: direct gets half of the remaining time, then the proxy
        const left = timeoutMs - (Date.now() - t0);
        const sub = new AbortController();
        const subTimer = setTimeout(() => sub.abort(), Math.max(1000, left / 2));
        const onAbort = () => sub.abort();
        ctrl.signal.addEventListener("abort", onAbort);
        try {
          return await once(false, sub.signal);
        } catch (e) {
          if (ctrl.signal.aborted || !isNetErr(e)) throw e;
          viaProxy = true;
          return await once(true, ctrl.signal);
        } finally {
          clearTimeout(subTimer);
          ctrl.signal.removeEventListener("abort", onAbort);
        }
      };
      let res: Awaited<ReturnType<typeof ufetch>>;
      try {
        res = await send();
      } catch (e) {
        // the redirect target resolves but does not answer (name / port only valid elsewhere)
        if (!(opts.sameHostRetry && !retried && hop > 0 && u.host !== start.host) || ctrl.signal.aborted || !isNetErr(e)) throw e;
        retried = true;
        current = start.origin + u.pathname + u.search;
        continue;
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location")!, u).toString();
        await res.body?.cancel();
        continue;
      }
      const buf = await readCapped(res as unknown as Response, maxBytes);
      const headers = res.headers as unknown as Headers;
      return { url: current, status: res.status, headers, buf, viaProxy: viaProxy && !mustDirect, get text() { return decodeText(buf, headers); } };
    }
    throw new Error("重定向次数过多");
  } finally {
    clearTimeout(timer);
  }
}

const TLS_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|SSL|EPROTO/i;

/** short Chinese reason for a failed fetch (shown in the icon refresh toast) */
export function fetchErrorReason(e: unknown): string {
  if (e instanceof BlockedHostError) return /内网/.test(e.message) ? `${e.message}（可在「系统设置 → 网络抓取」允许）` : e.message;
  const err = e as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = err?.cause?.code ?? err?.code ?? "";
  const msg = `${err?.cause?.message ?? ""} ${err?.message ?? ""}`;
  if (err?.name === "AbortError" || /abort|timeout|UND_ERR_.*TIMEOUT|ETIMEDOUT/i.test(code + msg)) return "连接超时";
  if (code === "ECONNREFUSED") return "连接被拒绝（端口未开放）";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "域名无法解析";
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "主机不可达";
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return "连接被重置";
  if (/bad port/i.test(msg)) return "该端口被浏览器标准禁止抓取";
  if (TLS_CODES.test(code) || /certificate|ssl|tls/i.test(msg)) return "HTTPS 证书无法验证";
  return (err?.message ?? String(e)).slice(0, 60) || "请求失败";
}

/** fetch done for the admin (add / edit / refresh, agent tools, import + background backfill) */
export const adminFetch = (url: string, opts: Omit<SafeFetchOpts, "scope"> = {}) => safeFetch(url, { ...opts, scope: "admin" });

/** settings page 「测试」: fetch one URL through the given proxy (or the saved one) */
export async function testProxy(target: string, proxyUrl: string, password: string) {
  const t0 = Date.now();
  const d = makeProxyDispatcher(proxyUrl, password);
  try {
    const r = await safeFetch(target, { timeoutMs: 10000, maxBytes: 256 * 1024, net: { proxy: d, mode: "all", policy: PUBLIC_ONLY } });
    return { ok: r.status < 400, status: r.status, ms: Date.now() - t0, bytes: r.buf.length };
  } finally {
    void d.close().catch(() => {});
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes);
}

function decodeText(buf: Buffer, headers: Headers) {
  const ct = headers.get("content-type") ?? "";
  const m = ct.match(/charset=([\w-]+)/i) ?? buf.subarray(0, 2048).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i);
  const charset = (m?.[1] ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}
