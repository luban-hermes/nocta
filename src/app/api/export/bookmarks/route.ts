import { requireAdmin } from "@/lib/auth";
import { exportBookmarks } from "@/lib/exporter";

export const dynamic = "force-dynamic";

/** 导出: standard Netscape bookmark HTML (any browser can import it) */
export async function GET() {
  const deny = await requireAdmin();
  if (deny) return deny;
  const html = await exportBookmarks();
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-disposition": `attachment; filename="nocta-bookmarks-${stamp}.html"`,
      "cache-control": "no-store",
    },
  });
}
