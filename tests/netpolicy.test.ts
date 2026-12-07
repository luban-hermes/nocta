/* v0.6.1 内网白名单 / 内网判断 / 决策 单测 — run: npx tsx tests/netpolicy.test.ts */
import { decide, hostWhitelisted, ipWhitelisted, isMetadataAddr, isPrivateAddr, parseEntry, parseProxyUrl, parseWhitelist, stripProxyPassword } from "../src/lib/netpolicy";

let fail = 0, n = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  n++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fail++; console.log(`✗ ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};

// —— entry parsing
for (const ok of ["10.0.0.1", "192.168.1.0/24", "fd7a:115c:a1e0::/48", "::1", "::ffff:10.0.0.1", "2001:db8::1/128", "nas.lan", "*.lan", "*.ts.net", "my_host", "0.0.0.0/0", "::/0"]) eq(`valid ${ok}`, !!parseEntry(ok), true);
for (const bad of ["300.1.1.1", "10.0.0.0/33", "fd00::/129", "1.2.3", "*.", "*", "a..b", "-bad.lan", "http://x.lan", "10.0.0.1/abc", "01.2.3.4", ":::1", "1:2:3:4:5:6:7:8:9", "*.10.0.0"]) eq(`invalid ${bad}`, parseEntry(bad), null);
const wl = parseWhitelist("192.168.1.0/24, fd7a:115c:a1e0::/48\n*.lan nas.home  100.100.1.2 bogus..x 169.254.169.254");
eq("errors", wl.errors, ["bogus..x"]);
eq("entries", wl.entries.length, 6);

// —— matching
eq("cidr v4 in", ipWhitelisted("192.168.1.77", wl.entries), "range");
eq("cidr v4 out", ipWhitelisted("192.168.2.1", wl.entries), null);
eq("cidr v6 in", ipWhitelisted("fd7a:115c:a1e0:ab12::1", wl.entries), "range");
eq("cidr v6 out", ipWhitelisted("fd7a:115c:a1e1::1", wl.entries), null);
eq("exact ip", ipWhitelisted("100.100.1.2", wl.entries), "exact");
eq("mapped v4", ipWhitelisted("::ffff:192.168.1.5", wl.entries), "range");
eq("wild sub", hostWhitelisted("nas.lan", wl.entries), true);
eq("wild deep", hostWhitelisted("a.b.lan", wl.entries), true);
eq("wild apex not matched", hostWhitelisted("lan", wl.entries), false);
eq("wild suffix trick", hostWhitelisted("evil-lan", wl.entries), false);
eq("host exact", hostWhitelisted("NAS.home.", wl.entries), true);
eq("host sub not matched", hostWhitelisted("x.nas.home", wl.entries), false);

// —— private ranges
for (const p of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "100.64.0.1", "100.127.255.254", "127.0.0.1", "169.254.1.1", "0.0.0.0", "::1", "::", "fc00::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:10.0.0.1", "224.0.0.1"]) eq(`private ${p}`, isPrivateAddr(p), true);
for (const p of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8"]) eq(`public ${p}`, isPrivateAddr(p), false);
eq("metadata v4", isMetadataAddr("169.254.169.254"), true);
eq("metadata v6", isMetadataAddr("fd00:ec2:0::254"), true);

// —— decisions
const off = { allowPrivate: false, whitelist: [] };
const on = { allowPrivate: true, whitelist: [] };
const W = (t: string) => ({ allowPrivate: false, whitelist: parseWhitelist(t).entries });
eq("public ok", decide("example.com", ["93.184.215.14"], off), { ok: true, direct: false });
eq("private blocked by default", decide("nas", ["192.168.1.5"], off).ok, false);
eq("literal private blocked", decide("127.0.0.1", [], off).ok, false);
eq("tailscale cgnat blocked", decide("box", ["100.101.102.103"], off).ok, false);
eq("ula v6 blocked", decide("[fd7a:115c:a1e0::5]", [], off).ok, false);
eq(".local blocked", decide("printer.local", ["192.168.1.9"], off).ok, false);
eq("localhost blocked", decide("localhost", ["127.0.0.1"], off).ok, false);
eq("switch allows private (direct)", decide("nas", ["192.168.1.5"], on), { ok: true, direct: true });
eq("switch allows .local", decide("printer.local", ["192.168.1.9"], on), { ok: true, direct: true });
eq("switch still blocks metadata", decide("169.254.169.254", [], on).ok, false);
eq("switch blocks metadata via dns", decide("meta.internal", ["169.254.169.254"], on).ok, false);
eq("cidr whitelist does not open metadata", decide("169.254.169.254", [], W("169.254.0.0/16")).ok, false);
eq("exact whitelist opens metadata", decide("169.254.169.254", [], W("169.254.169.254")), { ok: true, direct: true });
eq("v6 metadata blocked", decide("fd00:ec2::254", [], on).ok, false);
eq("whitelist cidr allows", decide("nas", ["192.168.1.5"], W("192.168.1.0/24")), { ok: true, direct: true });
eq("whitelist cidr other subnet blocked", decide("nas", ["192.168.2.5"], W("192.168.1.0/24")).ok, false);
eq("whitelist host wildcard allows", decide("nas.lan", ["10.0.0.5"], W("*.lan")), { ok: true, direct: true });
eq("whitelist host wildcard allows .ts.net", decide("box.tail1234.ts.net", ["100.88.1.2"], W("*.ts.net")), { ok: true, direct: true });
eq("mixed: one private addr blocks", decide("dual.example", ["93.184.215.14", "10.0.0.1"], off).ok, false);
eq("whitelisted public ip goes direct", decide("x.example", ["93.184.215.14"], W("93.184.215.14")), { ok: true, direct: true });
eq("unresolvable public name → proxy only", decide("blocked-dns.example", null, off), { ok: true, direct: false });
eq("unresolvable whitelisted name", decide("nas.lan", null, W("*.lan")).ok, false);

// —— proxy URL
eq("socks5 default port", parseProxyUrl("socks5://127.0.0.1")?.port, 1080);
eq("http creds", parseProxyUrl("http://u%40x:p%3Aw@proxy:3128"), { protocol: "http", host: "proxy", port: 3128, username: "u@x", password: "p:w" });
eq("socks5h", parseProxyUrl("socks5h://h:9050")?.protocol, "socks5h");
eq("password override", parseProxyUrl("http://u@h:1", "sec")?.password, "sec");
eq("bad scheme", parseProxyUrl("ftp://h:1"), null);
eq("path rejected", parseProxyUrl("http://h:1/x"), null);
eq("strip http", stripProxyPassword("http://u:p@h:8080"), { url: "http://u@h:8080", password: "p" });
eq("strip socks", stripProxyPassword("socks5://u:p@h:1080"), { url: "socks5://u@h:1080", password: "p" });
eq("strip none", stripProxyPassword("socks5://h:1080"), { url: "socks5://h:1080", password: "" });

console.log(`${n - fail}/${n} passed`);
process.exit(fail ? 1 : 0);
