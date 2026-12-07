import { requireAdmin } from "@/lib/auth";
import { json } from "@/lib/http";
import { listSessions } from "@/lib/assistant-sessions";

export const dynamic = "force-dynamic";

/** the admin's AI 助手 conversations, newest first (v0.6.0) */
export async function GET() {
  const deny = await requireAdmin();
  if (deny) return deny;
  return json({ items: await listSessions() });
}
