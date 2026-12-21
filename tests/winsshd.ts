/* v0.6.3 e2e helper: a fake Windows OpenSSH server (cmd.exe default shell, GBK errors) — run: npx tsx tests/winsshd.ts 2298 */
import { utils } from "ssh2";
import { startSshServer } from "./ssh-fixture";

const WIN_JSON = JSON.stringify({ nocta: 1, host: "WIN-E2E", caption: "Microsoft Windows 11 专业版", version: "10.0.22631", uptime: 7200, cpu: 23.4, memTotalKB: 8388608, memFreeKB: 2097152, diskSize: 256000000000, diskFree: 128000000000, rx1: 100, tx1: 100, rx2: 2148, tx2: 1124 });
startSshServer({ hostKey: utils.generateKeyPairSync("ed25519").private, pubKeys: [], windows: { shell: "cmd", winJson: WIN_JSON }, port: Number(process.argv[2] || 2298) }).then((s) => console.log("win sshd on", s.port));
