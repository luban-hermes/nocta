/* v0.6.3 Windows SSH 监控测试：GBK 输出解码、cmd / PowerShell 识别、PowerShell JSON 解析，
 * 以及模拟 Windows 的 ssh2 服务器（拒绝 POSIX 脚本，只回答 powershell -EncodedCommand）。
 * run: npx tsx --conditions=react-server tests/sshwin.e2e.ts
 * 注意：没有真实 Windows 主机，PowerShell 采集脚本本身未在真实 Windows 上运行过。 */
import { utils } from "ssh2";
import { CMD_GBK_ERR, startSshServer } from "./ssh-fixture";
import { COLLECT, WIN_COLLECT, WIN_PS, commandFailReason, decodeOutput, looksWindows, parseWinCollect, sshCollect, sshErrorReason, type SshTarget } from "../src/lib/sshmon";

let fail = 0, n = 0;
const ok = (name: string, cond: boolean, info?: unknown) => {
  n++;
  if (!cond) fail++;
  console.log(`${cond ? "✓" : "✗"} ${name}${cond ? "" : " — " + JSON.stringify(info)}`);
};

// sample output of WIN_PS (shape as printed by Windows PowerShell 5.1 ConvertTo-Json -Compress; Chinese caption)
const WIN_JSON = JSON.stringify({ nocta: 1, host: "WIN-SRV01", caption: "Microsoft Windows Server 2022 Datacenter 中文版", version: "10.0.20348", uptime: 93784, cpu: 12.5, memTotalKB: 16777216, memFreeKB: 4194304, diskSize: 214748364800, diskFree: 85899345920, rx1: 1000000, tx1: 500000, rx2: 1250000, tx2: 520000 });

(async () => {
  // —— decoding
  const gbkText = decodeOutput(CMD_GBK_ERR);
  ok("GBK stderr decoded", gbkText.startsWith("'LC_ALL' 不是内部或外部命令，也不是可运行的程序"), gbkText);
  ok("UTF-8 kept", decodeOutput(Buffer.from("主机 web-1 ✓")) === "主机 web-1 ✓");
  ok("ASCII kept", decodeOutput(Buffer.from("cpu  1 2 3")) === "cpu  1 2 3");
  ok("no U+FFFD in GBK decode", !gbkText.includes("\ufffd"));

  // —— detection
  ok("cmd zh detected", looksWindows(gbkText));
  ok("cmd en detected", looksWindows("'LC_ALL' is not recognized as an internal or external command,\r\noperable program or batch file."));
  ok("powershell en detected", looksWindows("The term 'LC_ALL=C' is not recognized as the name of a cmdlet, function, script file, or operable program."));
  ok("powershell zh detected", looksWindows("LC_ALL=C : 无法将“LC_ALL=C”项识别为 cmdlet、函数、脚本文件或可运行程序的名称。"));
  ok("linux error not windows", !looksWindows("sh: 1: head: not found") && !looksWindows("bash: df: command not found"));

  // —— PowerShell JSON parser
  const w = parseWinCollect(WIN_JSON + "\r\n");
  ok("win: values", w.hostname === "WIN-SRV01" && w.cpu === 12.5 && w.mem === 75 && w.memTotal === 16777216 * 1024 && w.disk === 60 && w.diskTotal === 214748364800 && w.rxRate === 250000 && w.txRate === 20000 && w.uptime === 93784 && w.load === "", w);
  ok("win: os caption + version", w.os === "Microsoft Windows Server 2022 Datacenter 中文版 · 10.0.20348", w.os);
  const nul = parseWinCollect(JSON.stringify({ nocta: 1, host: "X", caption: "Windows 10", version: "10.0", uptime: null, cpu: null, memTotalKB: null, memFreeKB: null, diskSize: null, diskFree: null, rx1: 0, tx1: 0, rx2: 0, tx2: 0 }));
  ok("win: nulls stay null", nul.cpu === null && nul.mem === null && nul.disk === null && nul.uptime === null && nul.rxRate === 0, nul);
  let thrown = "";
  try { parseWinCollect("#< CLIXML\r\n<Objs/>"); } catch (e) { thrown = (e as Error).message; }
  ok("win: no JSON → short Chinese", thrown === "无法读取 Windows 服务器信息（PowerShell 无输出）", thrown);

  // —— command / reason helpers
  ok("encoded command decodes to WIN_PS", Buffer.from(WIN_COLLECT.split(" ").pop()!, "base64").toString("utf16le") === WIN_PS);
  ok("encoded command fits cmd.exe (< 8191)", WIN_COLLECT.length < 8000, WIN_COLLECT.length);
  ok("PS script locale-independent (CIM, no Get-Counter)", /Get-CimInstance/.test(WIN_PS) && !/Get-Counter/.test(WIN_PS));
  ok("reason: powershell missing", commandFailReason("'powershell' 不是内部或外部命令，也不是可运行的程序", "x", true) === "Windows 上找不到 PowerShell，无法读取服务器信息");
  ok("reason: clixml stripped", commandFailReason("#< CLIXML\r\n<Objs Version=...>", "无法读取 Windows 服务器信息（PowerShell 无输出）", true) === "无法读取 Windows 服务器信息（PowerShell 无输出）");

  // —— ssh2 fixtures emulating Windows
  const hostKey = utils.generateKeyPairSync("ed25519").private;
  const logCmd: string[] = [], logPs: string[] = [], logMiss: string[] = [];
  const cmd = await startSshServer({ hostKey, pubKeys: [], windows: { shell: "cmd", winJson: WIN_JSON }, log: logCmd });
  const psh = await startSshServer({ hostKey, pubKeys: [], windows: { shell: "powershell", winJson: WIN_JSON }, log: logPs });
  const miss = await startSshServer({ hostKey, pubKeys: [], windows: { shell: "cmd", winJson: WIN_JSON, psMissing: true }, log: logMiss });
  const base: SshTarget = { host: "127.0.0.1", port: cmd.port, user: "mon", hostKey: "", auth: "password", password: "pw-ok" };

  const r1 = await sshCollect(base);
  ok("cmd.exe: detected windows", r1.os === "windows" && r1.metrics.hostname === "WIN-SRV01" && r1.metrics.cpu === 12.5, r1);
  ok("cmd.exe: POSIX tried first, then PowerShell", logCmd.length === 2 && logCmd[0] === COLLECT && logCmd[1] === WIN_COLLECT, logCmd.map((c) => c.slice(0, 30)));
  logCmd.length = 0;
  const r2 = await sshCollect({ ...base, os: "windows" });
  ok("remembered os: PowerShell only", r2.os === "windows" && logCmd.length === 1 && logCmd[0] === WIN_COLLECT, logCmd.map((c) => c.slice(0, 30)));

  const r3 = await sshCollect({ ...base, port: psh.port });
  ok("PowerShell default shell: detected", r3.os === "windows" && r3.metrics.os.startsWith("Microsoft Windows Server 2022"), r3.metrics);

  let e4 = "";
  await sshCollect({ ...base, port: miss.port }).catch((e) => (e4 = sshErrorReason(e)));
  ok("no PowerShell: short readable Chinese", e4 === "Windows 上找不到 PowerShell，无法读取服务器信息", e4);
  ok("error has no mojibake", !/\ufffd|�/.test(e4));

  // remembered "windows" but the host is Linux now → re-detect
  const { startSshServer: s2 } = await import("./ssh-fixture");
  const linux = await s2({ hostKey, pubKeys: [] });
  const r5 = await sshCollect({ ...base, port: linux.port, os: "windows" });
  ok("re-detect: windows → linux", r5.os === "linux" && r5.metrics.cpu !== null, r5.os);
  const r6 = await sshCollect({ ...base, port: linux.port });
  ok("linux still linux", r6.os === "linux" && !!r6.metrics.load, r6.metrics.load);

  cmd.close(); psh.close(); miss.close(); linux.close();
  console.log(`\n${n - fail}/${n} passed`);
  process.exit(fail ? 1 : 0);
})();
