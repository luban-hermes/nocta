import "server-only";
import { createHash } from "node:crypto";
import { Client, utils, type ConnectConfig } from "ssh2";

/*
 * v0.6.2 (item 30) — 「SSH 登录」 server monitors: Nocta logs in over SSH and reads /proc + df itself, so nothing
 * is installed on the server and new metrics only need a change here. Auth: password, or an OpenSSH / PEM private
 * key (RSA / ECDSA / Ed25519) with an optional passphrase. Host key: trust on first use, then pinned.
 */

/** plain POSIX sh: two /proc samples one second apart (CPU + network rate), memory, root disk, uptime, load */
export const COLLECT = [
  "LC_ALL=C; export LC_ALL",
  "s1=$(head -n1 /proc/stat 2>/dev/null); n1=$(cat /proc/net/dev 2>/dev/null); sleep 1",
  "s2=$(head -n1 /proc/stat 2>/dev/null); n2=$(cat /proc/net/dev 2>/dev/null)",
  'printf "%s\\n" "@stat1" "$s1" "@stat2" "$s2" "@net1" "$n1" "@net2" "$n2"',
  "echo @mem; cat /proc/meminfo 2>/dev/null",
  "echo @df; df -P -k / 2>/dev/null",
  "echo @uptime; cat /proc/uptime 2>/dev/null",
  "echo @load; cat /proc/loadavg 2>/dev/null",
  "echo @host; hostname 2>/dev/null || cat /proc/sys/kernel/hostname 2>/dev/null",
  'echo @os; (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || uname -s',
  "echo @kernel; uname -r 2>/dev/null",
  "echo @end",
].join("\n");

export type SshMetrics = {
  hostname: string;
  os: string;
  uptime: number | null;
  load: string;
  cpu: number | null;
  mem: number | null;
  memTotal: number | null;
  disk: number | null;
  diskTotal: number | null;
  rxRate: number;
  txRate: number;
};

const pct = (used: number, total: number) => (total > 0 ? Math.min(100, Math.round((used / total) * 1000) / 10) : null);

function cpuTimes(line: string): [number, number] | null {
  const f = line.trim().split(/\s+/);
  if (f[0] !== "cpu") return null;
  const n = f.slice(1).map(Number).filter((x) => Number.isFinite(x));
  if (n.length < 4) return null;
  const idle = n[3] + (n[4] ?? 0);
  return [idle, n.reduce((a, b) => a + b, 0)];
}

const VIRT = /^(lo|docker|veth|br-|virbr|cni|flannel|cali|tun|tap)/;
function netBytes(text: string): [number, number] {
  let rx = 0, tx = 0;
  for (const l of text.split("\n").slice(2)) {
    const m = l.trim().match(/^([^:]+):\s*(.*)$/);
    if (!m || VIRT.test(m[1])) continue;
    const f = m[2].split(/\s+/).map(Number);
    rx += f[0] || 0;
    tx += f[8] || 0;
  }
  return [rx, tx];
}

/** parse the output of COLLECT (pure; unit-tested) */
export function parseCollect(out: string): SshMetrics {
  const sec: Record<string, string> = {};
  let cur = "";
  for (const line of out.split("\n")) {
    const m = line.match(/^@(\w+)$/);
    if (m) {
      cur = m[1];
      sec[cur] = "";
    } else if (cur) sec[cur] += (sec[cur] ? "\n" : "") + line;
  }
  if (!("end" in sec) && !("stat1" in sec)) throw new Error("无法读取服务器信息（不是 Linux？）");
  const a = cpuTimes(sec.stat1 ?? ""), b = cpuTimes(sec.stat2 ?? "");
  let cpu: number | null = null;
  if (a && b && b[1] > a[1]) cpu = Math.min(100, Math.max(0, Math.round(((b[1] - a[1] - (b[0] - a[0])) / (b[1] - a[1])) * 1000) / 10));
  const [rx1, tx1] = netBytes(sec.net1 ?? ""), [rx2, tx2] = netBytes(sec.net2 ?? "");
  const kb = (k: string) => {
    const m = (sec.mem ?? "").match(new RegExp(`^${k}:\\s+(\\d+)`, "m"));
    return m ? Number(m[1]) * 1024 : null;
  };
  const memTotal = kb("MemTotal");
  const avail = kb("MemAvailable") ?? (kb("MemFree") ?? 0) + (kb("Buffers") ?? 0) + (kb("Cached") ?? 0);
  const df = (sec.df ?? "").split("\n")[1]?.trim().split(/\s+/);
  const diskTotal = df && Number(df[1]) ? Number(df[1]) * 1024 : null;
  const diskUsed = df && Number.isFinite(Number(df[2])) ? Number(df[2]) * 1024 : null;
  const up = Number((sec.uptime ?? "").trim().split(/\s+/)[0]);
  return {
    hostname: (sec.host ?? "").trim().split("\n")[0].slice(0, 80),
    os: [(sec.os ?? "").trim().split("\n")[0].slice(0, 80), (sec.kernel ?? "").trim().split("\n")[0].slice(0, 60)].filter(Boolean).join(" · "),
    uptime: Number.isFinite(up) && up > 0 ? Math.round(up) : null,
    load: (sec.load ?? "").trim().split(/\s+/).slice(0, 3).join(" ").slice(0, 40),
    cpu,
    mem: memTotal ? pct(memTotal - avail, memTotal) : null,
    memTotal,
    disk: diskTotal != null && diskUsed != null ? pct(diskUsed, diskTotal) : null,
    diskTotal,
    rxRate: Math.max(0, rx2 - rx1),
    txRate: Math.max(0, tx2 - tx1),
  };
}

export type SshAuth = { auth: "password" | "key"; password?: string; key?: string; passphrase?: string };

/** null when the key can be used, else a short reason */
export function checkPrivateKey(key: string, passphrase?: string): string | null {
  if (!key.trim()) return "请粘贴私钥";
  const r = utils.parseKey(key.trim(), passphrase || undefined);
  const k = Array.isArray(r) ? r[0] : r;
  if (k instanceof Error) {
    if (/encrypted|passphrase/i.test(k.message)) return passphrase ? "私钥口令不正确" : "该私钥有口令，请填写口令";
    return "私钥格式无法识别（支持 OpenSSH / PEM 的 RSA、ECDSA、Ed25519）";
  }
  if (!k || k.isPrivateKey?.() === false) return "这不是私钥（可能粘贴成了公钥）";
  return null;
}

export const fingerprint = (key: Buffer) => "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/, "");

export class HostKeyChanged extends Error {}

/** short Chinese reason for a failed SSH session */
export function sshErrorReason(e: unknown): string {
  if (e instanceof HostKeyChanged) return e.message;
  const err = e as { level?: string; code?: string; message?: string };
  const msg = err?.message ?? String(e);
  if (err?.level === "client-authentication" || /All configured authentication methods failed/i.test(msg)) return "认证失败（用户名、密码或私钥不对）";
  if (err?.level === "client-timeout" || /timed out/i.test(msg)) return "连接超时";
  if (err?.code === "ECONNREFUSED") return "连接被拒绝（SSH 端口未开放）";
  if (err?.code === "ENOTFOUND" || err?.code === "EAI_AGAIN") return "主机名无法解析";
  if (err?.code === "EHOSTUNREACH" || err?.code === "ENETUNREACH") return "主机不可达";
  if (err?.code === "ECONNRESET") return "连接被重置";
  if (/handshake|kex|no matching/i.test(msg)) return "SSH 握手失败（算法不兼容）";
  return msg.slice(0, 80);
}

export type SshTarget = { host: string; port: number; user: string; hostKey: string } & SshAuth;

/**
 * log in, run COLLECT, parse it. `hostKey` = the pinned fingerprint ("" = trust this one). Resolves with the
 * metrics and the fingerprint the server presented; rejects with HostKeyChanged when it differs from the pin.
 */
export function sshCollect(t: SshTarget, timeoutMs = 15000): Promise<{ metrics: SshMetrics; hostKey: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    const t0 = Date.now();
    let seen = "", done = false, keyChanged = false;
    const finish = (e: unknown, v?: { metrics: SshMetrics; hostKey: string; ms: number }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      c.end();
      if (e) reject(e);
      else resolve(v!);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error("timed out"), { level: "client-timeout" })), timeoutMs);
    c.on("ready", () => {
      c.exec(COLLECT, (err, stream) => {
        if (err) return finish(err);
        let out = "", errOut = "";
        stream.on("data", (d: Buffer) => {
          if (out.length < 256 * 1024) out += d.toString("utf8");
        });
        stream.stderr.on("data", (d: Buffer) => (errOut += d.toString("utf8").slice(0, 400)));
        stream.on("close", () => {
          try {
            finish(null, { metrics: parseCollect(out), hostKey: seen, ms: Date.now() - t0 });
          } catch (e) {
            finish(new Error(errOut.trim().split("\n")[0] || (e as Error).message));
          }
        });
      });
    });
    c.on("error", (e) => finish(keyChanged ? new HostKeyChanged("主机密钥已变更，确认无误后在表单中「重新信任」") : e));
    const cfg: ConnectConfig = {
      host: t.host.replace(/^\[|\]$/g, ""),
      port: t.port || 22,
      username: t.user || "root",
      readyTimeout: Math.min(timeoutMs, 12000),
      keepaliveInterval: 0,
      hostVerifier: (key: Buffer) => {
        seen = fingerprint(key);
        if (t.hostKey && t.hostKey !== seen) {
          keyChanged = true;
          return false;
        }
        return true;
      },
      ...(t.auth === "key" ? { privateKey: t.key, passphrase: t.passphrase || undefined } : { password: t.password ?? "", tryKeyboard: true }),
    };
    if (t.auth !== "key")
      c.on("keyboard-interactive", (_n, _i, _l, prompts, cb) => cb(prompts.map(() => t.password ?? "")));
    try {
      c.connect(cfg);
    } catch (e) {
      finish(e);
    }
  });
}
