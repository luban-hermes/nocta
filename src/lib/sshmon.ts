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
  if (!("stat1" in sec)) throw new Error("无法读取服务器信息（不是 Linux / Windows？）");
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

/* ---------------- v0.6.3: Windows (OpenSSH for Windows; default shell cmd.exe or PowerShell) ---------------- */

/**
 * PowerShell collector, CIM only (locale-independent): two raw processor / network samples one second apart,
 * memory + boot time + caption from Win32_OperatingSystem, the system drive. Prints one line of JSON (UTF-8).
 */
export const WIN_PS = [
  "$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'",
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
  "function N { $r=0; $t=0; foreach($i in @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface)){ if($i.Name -notmatch 'isatap|teredo|6to4|loopback|pseudo'){ $r+=[double]$i.BytesReceivedPersec; $t+=[double]$i.BytesSentPersec } }; ,@($r,$t) }",
  "function C { Get-CimInstance Win32_PerfRawData_PerfOS_Processor -Filter \"Name='_Total'\" }",
  "$c1=C; $n1=N; Start-Sleep -Seconds 1; $c2=C; $n2=N",
  "$cpu=$null; if($c1 -and $c2 -and $c2.Timestamp_Sys100NS -gt $c1.Timestamp_Sys100NS){ $cpu=[math]::Round((1-([double]$c2.PercentProcessorTime-[double]$c1.PercentProcessorTime)/([double]$c2.Timestamp_Sys100NS-[double]$c1.Timestamp_Sys100NS))*100,1) }",
  "if($cpu -eq $null){ $cpu=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average }",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='$($env:SystemDrive)'\"",
  "$up=$null; if($os.LastBootUpTime){ $up=[int64]((Get-Date)-$os.LastBootUpTime).TotalSeconds }",
  "[pscustomobject]@{ nocta=1; host=$env:COMPUTERNAME; caption=$os.Caption; version=$os.Version; uptime=$up; cpu=$cpu; memTotalKB=$os.TotalVisibleMemorySize; memFreeKB=$os.FreePhysicalMemory; diskSize=$d.Size; diskFree=$d.FreeSpace; rx1=$n1[0]; tx1=$n1[1]; rx2=$n2[0]; tx2=$n2[1] } | ConvertTo-Json -Compress",
].join("\n");

/** the command sent over SSH: -EncodedCommand (UTF-16LE base64) needs no quoting in cmd.exe or PowerShell */
export const WIN_COLLECT = `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(WIN_PS, "utf16le").toString("base64")}`;

let gbk: TextDecoder | null | undefined;
/** command output → text: UTF-8 when it is valid UTF-8, else GBK / CP936 (Chinese Windows console) */
export function decodeOutput(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {}
  if (gbk === undefined) {
    try {
      gbk = new TextDecoder("gbk");
    } catch {
      gbk = null;
    }
  }
  return gbk ? gbk.decode(buf) : buf.toString("latin1");
}

/** the POSIX script reached cmd.exe / PowerShell instead of sh */
export const looksWindows = (text: string) =>
  /不是内部或外部命令|is not recognized as an internal or external command|is not recognized as the name of a cmdlet|CommandNotFoundException|命令、函数、脚本文件|不是可运行的程序|无法将.+项识别为|batch file|批处理文件/i.test(text);

/** parse the JSON printed by WIN_PS (pure; unit-tested) */
export function parseWinCollect(out: string): SshMetrics {
  const a = out.indexOf("{"), b = out.lastIndexOf("}");
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(out.slice(a, b + 1));
  } catch {
    throw new Error("无法读取 Windows 服务器信息（PowerShell 无输出）");
  }
  if (a < 0 || j.nocta !== 1) throw new Error("无法读取 Windows 服务器信息（PowerShell 无输出）");
  const n = (k: string) => {
    const v = Number(j[k]);
    return j[k] != null && j[k] !== "" && Number.isFinite(v) ? v : null;
  };
  const memTotal = n("memTotalKB") != null ? n("memTotalKB")! * 1024 : null;
  const memFree = n("memFreeKB") != null ? n("memFreeKB")! * 1024 : null;
  const diskTotal = n("diskSize") || null;
  const diskFree = n("diskFree");
  const cpu = n("cpu");
  const up = n("uptime");
  const str = (k: string, max: number) => String(j[k] ?? "").trim().slice(0, max);
  return {
    hostname: str("host", 80),
    os: [str("caption", 80), str("version", 60)].filter(Boolean).join(" · "),
    uptime: up != null && up > 0 ? Math.round(up) : null,
    load: "", // no load average on Windows
    cpu: cpu == null ? null : Math.min(100, Math.max(0, Math.round(cpu * 10) / 10)),
    mem: memTotal && memFree != null ? pct(memTotal - memFree, memTotal) : null,
    memTotal,
    disk: diskTotal && diskFree != null ? pct(diskTotal - diskFree, diskTotal) : null,
    diskTotal,
    rxRate: Math.max(0, (n("rx2") ?? 0) - (n("rx1") ?? 0)),
    txRate: Math.max(0, (n("tx2") ?? 0) - (n("tx1") ?? 0)),
  };
}

/** short Chinese reason when a command produced nothing usable (first meaningful stderr line, never mojibake) */
export function commandFailReason(stderr: string, fallback: string, windows = false): string {
  const line = stderr.replace(/#<\s*CLIXML[\s\S]*/i, "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  if (windows) {
    if (/powershell/i.test(line) && looksWindows(line)) return "Windows 上找不到 PowerShell，无法读取服务器信息";
    if (/access is denied|拒绝访问/i.test(line)) return "Windows 拒绝访问（请使用有权限读取系统信息的账号）";
    return line ? `Windows 采集失败：${line.slice(0, 60)}` : fallback;
  }
  if (looksWindows(line)) return "对方是 Windows，但未能执行 PowerShell 采集";
  return line ? line.slice(0, 80) : fallback;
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

export type SshOs = "linux" | "windows";
export type SshTarget = { host: string; port: number; user: string; hostKey: string; /** v0.6.3: OS seen last time ("" = detect) */ os?: SshOs | "" } & SshAuth;
export type SshResult = { metrics: SshMetrics; hostKey: string; ms: number; os: SshOs };

/** run one command, collecting stdout / stderr as bytes (decoded once at the end: GBK can split across chunks) */
function run(c: Client, cmd: string): Promise<{ out: string; err: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    c.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      const out: Buffer[] = [], errb: Buffer[] = [];
      let ol = 0, el = 0, code: number | null = null;
      stream.on("data", (d: Buffer) => {
        if (ol < 256 * 1024) (out.push(d), (ol += d.length));
      });
      stream.stderr.on("data", (d: Buffer) => {
        if (el < 8 * 1024) (errb.push(d), (el += d.length));
      });
      stream.on("exit", (c2: number | null) => (code = c2));
      stream.on("close", () => resolve({ out: decodeOutput(Buffer.concat(out)), err: decodeOutput(Buffer.concat(errb)), code }));
    });
  });
}

/** Linux first (or Windows first when that is what was seen last); the other one when the output says so */
async function collectOn(c: Client, os: SshOs | "" | undefined): Promise<{ metrics: SshMetrics; os: SshOs }> {
  const tryWin = async () => {
    const r = await run(c, WIN_COLLECT);
    try {
      return { metrics: parseWinCollect(r.out), os: "windows" as const };
    } catch (e) {
      throw new Error(commandFailReason(r.err, (e as Error).message, true));
    }
  };
  if (os === "windows") {
    try {
      return await tryWin();
    } catch (e) {
      // re-detect: the host may have been reinstalled / the address now points elsewhere
      const r = await run(c, COLLECT);
      try {
        return { metrics: parseCollect(r.out), os: "linux" };
      } catch {
        throw e;
      }
    }
  }
  const r = await run(c, COLLECT);
  // cmd.exe / PowerShell answered: "'LC_ALL' 不是内部或外部命令…" / "The term 'LC_ALL=C' is not recognized…"
  if (looksWindows(r.err) || looksWindows(r.out)) return tryWin();
  try {
    return { metrics: parseCollect(r.out), os: "linux" };
  } catch (e) {
    throw new Error(commandFailReason(r.err, (e as Error).message));
  }
}

/**
 * log in, collect, parse. `hostKey` = the pinned fingerprint ("" = trust this one). Resolves with the metrics, the
 * fingerprint the server presented and the OS it turned out to be; rejects with HostKeyChanged when the key differs.
 */
export function sshCollect(t: SshTarget, timeoutMs = 15000): Promise<SshResult> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    const t0 = Date.now();
    let seen = "", done = false, keyChanged = false;
    const finish = (e: unknown, v?: SshResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      c.end();
      if (e) reject(e);
      else resolve(v!);
    };
    // Windows: PowerShell start-up + two CIM samples can take several seconds on the first run
    const timer = setTimeout(() => finish(Object.assign(new Error("timed out"), { level: "client-timeout" })), timeoutMs + 10000);
    c.on("ready", () => {
      collectOn(c, t.os).then(
        (r) => finish(null, { ...r, hostKey: seen, ms: Date.now() - t0 }),
        (e) => finish(e),
      );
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
