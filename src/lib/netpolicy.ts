/*
 * v0.6.1 (item 27) — which destinations the server may fetch (icons / titles / covers).
 * Pure module (no node imports): also used by the settings page to validate the whitelist inline.
 *
 * Whitelist entries: IPv4 / IPv6 address, CIDR (v4/v6), hostname, or wildcard hostname (*.example.lan
 * matches sub-domains only). Separated by newlines, commas or spaces.
 */

export type Entry =
  | { kind: "ip"; v: 4 | 6; n: bigint; raw: string }
  | { kind: "cidr"; v: 4 | 6; n: bigint; bits: number; raw: string }
  | { kind: "host"; host: string; raw: string }
  | { kind: "wild"; suffix: string; raw: string };

export function parseIPv4(s: string): bigint | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  let n = 0n;
  for (let i = 1; i <= 4; i++) {
    const p = Number(m[i]);
    if (p > 255 || (m[i].length > 1 && m[i][0] === "0")) return null;
    n = (n << 8n) | BigInt(p);
  }
  return n;
}

export function parseIPv6(s: string): bigint | null {
  let v = s.toLowerCase().replace(/^\[|\]$/g, "");
  if (v.includes("%")) v = v.slice(0, v.indexOf("%"));
  if (!/^[0-9a-f:.]+$/.test(v) || !v.includes(":")) return null;
  // trailing embedded IPv4 (::ffff:1.2.3.4)
  let tail: number[] = [];
  const m4 = v.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m4) {
    const n4 = parseIPv4(m4[2]);
    if (n4 === null) return null;
    tail = [Number(n4 >> 16n), Number(n4 & 0xffffn)];
    v = m4[1].endsWith("::") ? m4[1] : m4[1].slice(0, -1);
  }
  const dbl = v.split("::");
  if (dbl.length > 2) return null;
  const part = (x: string) => (x === "" ? [] : x.split(":"));
  const head = part(dbl[0]);
  const rest = dbl.length === 2 ? part(dbl[1]) : [];
  const groups = head.length + rest.length + tail.length;
  if (dbl.length === 1 ? groups !== 8 : groups > 7) return null;
  const all = [...head, ...Array(8 - groups).fill("0"), ...rest];
  let n = 0n;
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  for (const t of tail) n = (n << 16n) | BigInt(t);
  return n;
}

/** {v, n} for an IP literal, IPv4-mapped IPv6 folded to IPv4 */
export function parseIp(s: string): { v: 4 | 6; n: bigint } | null {
  const a = parseIPv4(s);
  if (a !== null) return { v: 4, n: a };
  const b = parseIPv6(s);
  if (b === null) return null;
  if (b >> 32n === 0xffffn) return { v: 4, n: b & 0xffffffffn };
  return { v: 6, n: b };
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$/;

export function parseEntry(raw: string): Entry | null {
  const s = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!s) return null;
  const slash = s.indexOf("/");
  if (slash > 0) {
    const ip = parseIp(s.slice(0, slash));
    const bitsS = s.slice(slash + 1);
    if (!ip || !/^\d{1,3}$/.test(bitsS)) return null;
    const bits = Number(bitsS);
    const width = ip.v === 4 ? 32 : 128;
    // IPv4-mapped ::ffff:a.b.c.d/120 → fold prefix too
    const b = ip.v === 4 && parseIPv4(s.slice(0, slash)) === null ? bits - 96 : bits;
    if (b < 0 || b > width) return null;
    return { kind: "cidr", v: ip.v, n: ip.n, bits: b, raw };
  }
  const ip = parseIp(s);
  if (ip) return { kind: "ip", ...ip, raw };
  if (s.startsWith("*.")) {
    const suf = s.slice(2);
    return HOST_RE.test(suf) && !/^[\d.]+$/.test(suf) ? { kind: "wild", suffix: suf, raw } : null;
  }
  if (/^[\d.]+$/.test(s)) return null; // malformed IPv4
  return HOST_RE.test(s) ? { kind: "host", host: s, raw } : null;
}

export function splitList(text: string) {
  return text.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean);
}

/** parse a whitelist; `errors` lists the entries that are not valid */
export function parseWhitelist(text: string): { entries: Entry[]; errors: string[] } {
  const entries: Entry[] = [];
  const errors: string[] = [];
  for (const t of splitList(text ?? "")) {
    const e = parseEntry(t);
    if (e) entries.push(e);
    else errors.push(t);
  }
  return { entries, errors };
}

const normHost = (h: string) => h.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

export function hostWhitelisted(host: string, list: Entry[]): boolean {
  const h = normHost(host);
  return list.some((e) => (e.kind === "host" ? e.host === h : e.kind === "wild" ? h.endsWith("." + e.suffix) : false));
}

function inCidr(ip: { v: 4 | 6; n: bigint }, e: { v: 4 | 6; n: bigint; bits: number }) {
  if (ip.v !== e.v) return false;
  const width = BigInt(ip.v === 4 ? 32 : 128);
  const shift = width - BigInt(e.bits);
  return ip.n >> shift === e.n >> shift;
}

/** "exact" = an IP entry equal to the address; "range" = inside a CIDR entry */
export function ipWhitelisted(addr: string, list: Entry[]): "exact" | "range" | null {
  const ip = parseIp(addr);
  if (!ip) return null;
  if (list.some((e) => e.kind === "ip" && e.v === ip.v && e.n === ip.n)) return "exact";
  if (list.some((e) => e.kind === "cidr" && inCidr(ip, e))) return "range";
  return null;
}

const C = (s: string) => parseEntry(s) as Extract<Entry, { kind: "cidr" }>;
const PRIVATE4 = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/3"].map(C);
const PRIVATE6 = ["::/127", "fc00::/7", "fe80::/10", "ff00::/8", "64:ff9b::/96", "2001:db8::/32"].map(C);

/** loopback, private, link-local, CGNAT, multicast, reserved; unparsable counts as private */
export function isPrivateAddr(addr: string): boolean {
  const ip = parseIp(addr);
  if (!ip) return true;
  return (ip.v === 4 ? PRIVATE4 : PRIVATE6).some((c) => inCidr(ip, c));
}

const METADATA = ["169.254.169.254", "fd00:ec2::254"].map((s) => parseIp(s)!);
/** cloud metadata endpoints — blocked even when private fetching is allowed (only an exact-IP whitelist entry opens them) */
export function isMetadataAddr(addr: string): boolean {
  const ip = parseIp(addr);
  return !!ip && METADATA.some((m) => m.v === ip.v && m.n === ip.n);
}

export const INTERNAL_NAME = /^localhost$|\.localhost$|\.local$|\.internal$/i;

export type Policy = { allowPrivate: boolean; whitelist: Entry[] };
export type Decision = { ok: true; direct: boolean } | { ok: false; reason: string };

/**
 * decide whether `host` (resolved to `addrs`) may be fetched. `direct` = private / whitelisted
 * destination → never through the proxy. Pass addrs = null when the name could not be resolved.
 */
export function decide(host: string, addrs: string[] | null, p: Policy): Decision {
  const h = normHost(host);
  const hostOk = hostWhitelisted(h, p.whitelist);
  const literal = parseIp(h) ? [h] : null;
  const list = literal ?? addrs;
  if (INTERNAL_NAME.test(h) && !hostOk && !p.allowPrivate) return { ok: false, reason: `拒绝访问内网地址：${h}` };
  if (!list) {
    // unresolvable locally — only a proxy (which resolves remotely) can still reach it
    return INTERNAL_NAME.test(h) || hostOk ? { ok: false, reason: `无法解析：${h}` } : { ok: true, direct: false };
  }
  if (!list.length) return { ok: false, reason: `无法解析：${h}` };
  let direct = hostOk || INTERNAL_NAME.test(h);
  for (const a of list) {
    const wl = ipWhitelisted(a, p.whitelist);
    if (isMetadataAddr(a)) {
      if (wl !== "exact") return { ok: false, reason: `拒绝访问云元数据地址：${h} → ${a}` };
      direct = true;
      continue;
    }
    if (wl) direct = true;
    if (isPrivateAddr(a)) {
      if (!(p.allowPrivate || hostOk || wl)) return { ok: false, reason: `拒绝访问内网地址：${h}${a === h ? "" : ` → ${a}`}` };
      direct = true;
    }
  }
  return { ok: true, direct };
}

/* ---------------- proxy URL ---------------- */

export type ProxyConf = { protocol: "http" | "https" | "socks5" | "socks5h"; host: string; port: number; username: string; password: string };

/** parse a proxy URL (http/https/socks5/socks5h, optional user:pass); null when invalid */
export function parseProxyUrl(url: string, password?: string): ProxyConf | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const protocol = u.protocol.replace(/:$/, "").toLowerCase();
  if (!["http", "https", "socks5", "socks5h"].includes(protocol) || !u.hostname) return null;
  if ((u.pathname && u.pathname !== "/") || u.search || u.hash) return null;
  const port = Number(u.port) || (protocol === "http" ? 80 : protocol === "https" ? 443 : 1080);
  return {
    protocol: protocol as ProxyConf["protocol"],
    host: u.hostname.replace(/^\[|\]$/g, ""),
    port,
    username: decodeURIComponent(u.username),
    password: password || decodeURIComponent(u.password),
  };
}

/** split "scheme://user:pass@host:port" into the URL without the password + the password */
export function stripProxyPassword(url: string): { url: string; password: string } {
  const s = url.trim();
  if (!s) return { url: "", password: "" };
  try {
    const u = new URL(s);
    const password = decodeURIComponent(u.password);
    u.password = "";
    return { url: u.toString().replace(/\/$/, ""), password };
  } catch {
    return { url: s, password: "" };
  }
}
