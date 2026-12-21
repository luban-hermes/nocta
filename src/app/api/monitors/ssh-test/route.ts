import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { body, fail, json } from "@/lib/http";
import { parseSsh, sshTargetOf, testSsh, type SshInput } from "@/lib/monitor";

export const dynamic = "force-dynamic";

/**
 * v0.6.2 form 「测试」: try an SSH login + one metrics read without saving anything.
 * Body: the form values; secrets left empty fall back to the saved ones of `id` (edit form).
 */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ id?: string; ssh?: string; host?: string; port?: number; user?: string } & SshInput>(req);
  const saved = b.id ? await prisma.monitor.findUnique({ where: { id: b.id } }) : null;
  const parsed = b.ssh ? parseSsh(b.ssh) : null;
  if (b.ssh && !parsed) return fail("无法识别 SSH 地址，例如：ssh root@203.0.113.50 -p 2222");
  const base = saved ?? { host: "", port: 22, sshUser: "root", sshAuth: "password", sshPassword: "", sshKey: "", sshPassphrase: "", sshHostKey: "" };
  const t = sshTargetOf(base, { ...b, host: parsed?.host ?? b.host, port: parsed?.port ?? b.port, user: parsed?.user ?? b.user });
  if (!t.host) return fail("请填写主机");
  if (t.auth === "key" ? !t.key : !t.password) return fail(t.auth === "key" ? "请粘贴私钥" : "请填写密码");
  return json(await testSsh(t));
}
