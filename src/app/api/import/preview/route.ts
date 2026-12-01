import { requireAdmin } from "@/lib/auth";
import { fail, json } from "@/lib/http";
import { MAX_IMPORT_BYTES, preview } from "@/lib/importer";

/** 导入第一步: a browser bookmark file (multipart `file`, or the HTML as the raw body) → preview + token */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_IMPORT_BYTES) return fail("文件太大（最大 30 MB）", 413);
  let html = "";
  try {
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const f = (await req.formData()).get("file");
      if (!(f instanceof Blob) || !f.size) return fail("请选择书签文件");
      if (f.size > MAX_IMPORT_BYTES) return fail("文件太大（最大 30 MB）", 413);
      html = await f.text();
    } else html = await req.text();
    return json(await preview(html));
  } catch (e) {
    return fail(e instanceof Error ? e.message : "无法读取文件");
  }
}
