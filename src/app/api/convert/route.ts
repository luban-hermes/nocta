import { requireAdmin } from "@/lib/auth";
import { convertItem } from "@/lib/convert";
import { body, fail, json } from "@/lib/http";

/** POST { kind: "site" | "content", id } → the row moved to the other table (v0.6.0) */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ kind?: string; id?: string }>(req);
  if ((b.kind !== "site" && b.kind !== "content") || !b.id) return fail("参数无效");
  try {
    return json(await convertItem(b.kind, b.id));
  } catch (e) {
    return fail(e instanceof Error ? e.message : "转换失败", 404);
  }
}
