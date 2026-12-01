import { readFile } from "node:fs/promises";
import path from "node:path";
import { canView } from "@/lib/auth";
import { COVER_MIME, COVER_RE, coversDir } from "@/lib/covers";

type Ctx = { params: Promise<{ file: string }> };
export const dynamic = "force-dynamic";

/** a cached cover image (v0.5.0); the name is the hash of the source URL, so it never changes → immutable */
export async function GET(_req: Request, { params }: Ctx) {
  if (!(await canView())) return new Response(null, { status: 401 });
  const { file } = await params;
  if (!COVER_RE.test(file)) return new Response(null, { status: 404 });
  const buf = await readFile(path.join(/*turbopackIgnore: true*/ coversDir(), file)).catch(() => null);
  if (!buf) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": COVER_MIME[file.split(".").pop()!] ?? "application/octet-stream",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
