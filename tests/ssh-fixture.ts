/* v0.6.2 test SSH server (ssh2 Server): password "pw-ok" for user "mon", or any of the given public keys.
 * `exec` runs the command with the local sh (Linux /proc), like a real server would. */
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Server, utils } from "ssh2";

/** cmd.exe on a Chinese Windows answering the POSIX script: "'LC_ALL' 不是内部或外部命令，也不是可运行的程序\r\n或批处理文件。" in GBK / CP936 */
export const CMD_GBK_ERR = Buffer.from("274c435f414c4c2720b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1eea3acd2b2b2bbcac7bfc9d4cbd0d0b5c4b3ccd0f20d0abbf2c5fab4a6c0edcec4bcfea1a30d0a", "hex");

/**
 * v0.6.3: `windows` emulates OpenSSH for Windows — "cmd" (GBK error for anything but powershell) or "powershell"
 * (English "is not recognized" error); `powershell -EncodedCommand …` answers with `winJson`. `log` records commands.
 */
export function startSshServer(opts: { hostKey: string; pubKeys: string[]; password?: string; windows?: { shell: "cmd" | "powershell"; winJson: string; psMissing?: boolean }; log?: string[]; port?: number }) {
  const allowed = opts.pubKeys.map((k) => utils.parseKey(k) as ReturnType<typeof utils.parseKey> & { getPublicSSH(): Buffer; verify(d: Buffer, s: Buffer, h?: string): boolean; type: string });
  const eq = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
  const srv = new Server({ hostKeys: [opts.hostKey] }, (client) => {
    client
      .on("authentication", (ctx) => {
        if (ctx.username !== "mon") return ctx.reject();
        if (ctx.method === "password" && ctx.password === (opts.password ?? "pw-ok")) return ctx.accept();
        if (ctx.method === "publickey") {
          const k = allowed.find((a) => a.type === ctx.key.algo && eq(a.getPublicSSH(), ctx.key.data));
          if (!k) return ctx.reject();
          if (!ctx.signature) return ctx.accept(); // key probe
          return k.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
        }
        ctx.reject(["password", "publickey"]);
      })
      .on("ready", () => {
        client.on("session", (accept) => {
          const session = accept();
          session.on("exec", (acc, _rej, info) => {
            const stream = acc();
            opts.log?.push(info.command);
            const w = opts.windows;
            if (w) {
              const m = info.command.match(/^powershell .*-EncodedCommand (\S+)$/);
              const ps = m ? Buffer.from(m[1], "base64").toString("utf16le") : "";
              if (m && !w.psMissing && /Win32_OperatingSystem/.test(ps) && /ConvertTo-Json/.test(ps)) {
                stream.write(Buffer.from(w.winJson + "\r\n", "utf8"));
                stream.exit(0);
              } else if (w.shell === "cmd" || (m && w.psMissing)) {
                stream.stderr.write(m ? Buffer.concat([Buffer.from("'powershell' "), CMD_GBK_ERR.subarray(9)]) : CMD_GBK_ERR);
                stream.exit(1);
              } else {
                stream.stderr.write(Buffer.from("LC_ALL=C : The term 'LC_ALL=C' is not recognized as the name of a cmdlet, function, script file, or operable program.\r\n"));
                stream.exit(1);
              }
              return stream.end();
            }
            const p = spawn("sh", ["-c", info.command]);
            const out: Buffer[] = [], err: Buffer[] = [];
            p.stdout.on("data", (d: Buffer) => out.push(d));
            p.stderr.on("data", (d: Buffer) => err.push(d));
            p.on("close", (code) => {
              stream.write(Buffer.concat(out));
              stream.stderr.write(Buffer.concat(err));
              stream.exit(code ?? 0);
              stream.end();
            });
          });
        });
      })
      .on("error", () => {});
  });
  return new Promise<{ port: number; close: () => void }>((r) => srv.listen(opts.port ?? 0, "127.0.0.1", () => r({ port: (srv.address() as AddressInfo).port, close: () => srv.close() })));
}
