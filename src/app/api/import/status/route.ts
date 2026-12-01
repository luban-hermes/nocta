import { requireAdmin } from "@/lib/auth";
import { fail, json } from "@/lib/http";
import { getJob } from "@/lib/importer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const job = getJob(new URL(req.url).searchParams.get("id") ?? "");
  return job ? json(job, { headers: { "cache-control": "no-store" } }) : fail("没有这个导入任务", 404);
}
