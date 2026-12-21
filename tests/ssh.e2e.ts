/* v0.6.2 「SSH 登录」 server monitor: password, keys (OpenSSH ed25519 / ecdsa / rsa, PEM rsa / ec), passphrase,
 * wrong password / key, host key pinning (trust on first use, change detected), output parser.
 * run: npx tsx --conditions=react-server tests/ssh.e2e.ts */
import { generateKeyPairSync } from "node:crypto";
import { utils } from "ssh2";
import { checkPrivateKey, fingerprint, parseCollect, sshCollect, sshErrorReason, type SshTarget } from "../src/lib/sshmon";
import { startSshServer } from "./ssh-fixture";

let fail = 0, n = 0;
const ok = (name: string, cond: unknown, extra = "") => {
  n++;
  if (!cond) {
    fail++;
    console.log(`✗ ${name} ${extra}`);
  } else console.log(`✓ ${name}`);
};
const err = (p: Promise<unknown>) => p.then(() => "", (e) => sshErrorReason(e));

// client keys
const ed = utils.generateKeyPairSync("ed25519");
const edPass = utils.generateKeyPairSync("ed25519", { passphrase: "s3cret", cipher: "aes256-cbc", rounds: 16 });
const ec = utils.generateKeyPairSync("ecdsa", { bits: 256 });
const rsa = utils.generateKeyPairSync("rsa", { bits: 2048 });
const pemRsa = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "pkcs1", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });
const pemRsaEnc = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "pkcs1", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem", cipher: "aes-256-cbc", passphrase: "pem-pass" } });
const pemEc = generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "sec1", format: "pem" } });
const stranger = utils.generateKeyPairSync("ed25519");
const pubOf = (priv: string, pass?: string) => {
  const k = utils.parseKey(priv, pass) as unknown as { getPublicSSH(): Buffer; type: string };
  return `${k.type} ${k.getPublicSSH().toString("base64")}`;
};

(async () => {
  const hostA = utils.generateKeyPairSync("ed25519").private;
  const hostB = utils.generateKeyPairSync("ed25519").private;
  const pubs = [ed.public, edPass.public, ec.public, rsa.public, pubOf(pemRsa.privateKey), pubOf(pemRsaEnc.privateKey, "pem-pass"), pubOf(pemEc.privateKey)];
  const A = await startSshServer({ hostKey: hostA, pubKeys: pubs });
  const B = await startSshServer({ hostKey: hostB, pubKeys: pubs });
  const fpA = fingerprint((utils.parseKey(hostA) as unknown as { getPublicSSH(): Buffer }).getPublicSSH());
  const base: SshTarget = { host: "127.0.0.1", port: A.port, user: "mon", hostKey: "", auth: "password", password: "pw-ok" };

  // —— password
  const r = await sshCollect(base);
  ok("password login + metrics", r.metrics.memTotal! > 0 && r.metrics.cpu != null && r.metrics.diskTotal! > 0 && !!r.metrics.hostname, JSON.stringify(r.metrics));
  ok("host key fingerprint (TOFU)", r.hostKey === fpA, `${r.hostKey} vs ${fpA}`);
  ok("uptime + load", (r.metrics.uptime ?? 0) > 0 && /^\d/.test(r.metrics.load), JSON.stringify(r.metrics));
  ok("wrong password", /认证失败/.test(await err(sshCollect({ ...base, password: "nope" }))));

  // —— keys
  for (const [name, key, pass] of [
    ["OpenSSH ed25519", ed.private, ""],
    ["OpenSSH ed25519 + passphrase", edPass.private, "s3cret"],
    ["OpenSSH ecdsa", ec.private, ""],
    ["OpenSSH rsa", rsa.private, ""],
    ["PEM rsa", pemRsa.privateKey, ""],
    ["PEM rsa + passphrase", pemRsaEnc.privateKey, "pem-pass"],
    ["PEM ec", pemEc.privateKey, ""],
  ] as const) {
    ok(`key valid: ${name}`, checkPrivateKey(key, pass) === null, String(checkPrivateKey(key, pass)));
    const x = await sshCollect({ ...base, auth: "key", key, passphrase: pass, password: "" }).then((v) => v.metrics.memTotal, (e) => sshErrorReason(e));
    ok(`key login: ${name}`, typeof x === "number" && x > 0, String(x));
  }
  ok("passphrase missing", /有口令/.test(checkPrivateKey(edPass.private, "") ?? ""), String(checkPrivateKey(edPass.private, "")));
  ok("passphrase wrong", /口令不正确/.test(checkPrivateKey(edPass.private, "bad") ?? ""), String(checkPrivateKey(edPass.private, "bad")));
  ok("public key pasted", !!checkPrivateKey(ed.public, ""), String(checkPrivateKey(ed.public, "")));
  ok("garbage", /无法识别/.test(checkPrivateKey("hello", "") ?? ""));
  ok("wrong key (not authorized)", /认证失败/.test(await err(sshCollect({ ...base, auth: "key", key: stranger.private, password: "" }))));

  // —— host key pinning
  ok("pinned key matches", (await sshCollect({ ...base, hostKey: fpA })).hostKey === fpA);
  const changed = await err(sshCollect({ ...base, port: B.port, hostKey: fpA }));
  ok("host key change detected", /主机密钥已变更/.test(changed), changed);

  // —— refused / timeout
  const refused = await err(sshCollect({ ...base, port: 1 }));
  ok("refused", /拒绝/.test(refused), refused);

  // —— parser on a non-Linux / odd output
  let thrown = "";
  try {
    parseCollect("sh: head: not found");
  } catch (e) {
    thrown = (e as Error).message;
  }
  ok("parser: not Linux", /无法读取/.test(thrown), thrown);
  const p = parseCollect(["@stat1", "cpu  100 0 100 800 0 0 0 0 0 0", "@stat2", "cpu  150 0 150 900 0 0 0 0 0 0", "@net1", "h1", "h2", "  eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0", "  lo: 5 0 0 0 0 0 0 0 5 0", "@net2", "h1", "h2", "  eth0: 3000 0 0 0 0 0 0 0 2500 0 0 0 0 0 0 0", "@mem", "MemTotal:       1000 kB", "MemAvailable:    250 kB", "@df", "Filesystem 1024-blocks Used Available Capacity Mounted on", "/dev/sda1 1000 400 600 40% /", "@uptime", "12345.6 100", "@load", "0.10 0.20 0.30 1/100 1", "@host", "web-1", "@os", "Debian GNU/Linux 12", "@kernel", "6.1.0", "@end"].join("\n"));
  ok("parser: values", p.cpu === 50 && p.mem === 75 && p.disk === 40 && p.rxRate === 2000 && p.txRate === 500 && p.uptime === 12346 && p.load === "0.10 0.20 0.30" && p.os === "Debian GNU/Linux 12 · 6.1.0", JSON.stringify(p));

  A.close();
  B.close();
  console.log(`\n${n - fail}/${n} passed`);
  process.exit(fail ? 1 : 0);
})();
