/* v0.6.2 test SSH server (ssh2 Server): password "pw-ok" for user "mon", or any of the given public keys.
 * `exec` runs the command with the local sh (Linux /proc), like a real server would. */
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Server, utils } from "ssh2";

export function startSshServer(opts: { hostKey: string; pubKeys: string[]; password?: string }) {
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
  return new Promise<{ port: number; close: () => void }>((r) => srv.listen(0, "127.0.0.1", () => r({ port: (srv.address() as AddressInfo).port, close: () => srv.close() })));
}
