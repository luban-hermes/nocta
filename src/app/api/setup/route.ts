import { NextResponse } from "next/server";
import { cookieOptions, createSession, needsSetup, rateLimit, SESSION_COOKIE, setPassword } from "@/lib/auth";
import { body, fail } from "@/lib/http";
import { saveSettings } from "@/lib/settings";
import { checkSetupCode, clearSetupCode } from "@/lib/setupcode";

/** first-run wizard: only works while no admin password exists, and only with the setup code from the server log */
export async function POST(req: Request) {
  if (!(await needsSetup())) return fail("已经初始化过了", 409);
  const rl = rateLimit(req);
  if (rl.blocked) return fail("尝试次数过多，请 10 分钟后再试", 429);
  const b = await body<{ code?: string; password?: string; publicMode?: boolean }>(req);
  if (!(await checkSetupCode(b.code ?? ""))) {
    rl.fail();
    return fail("初始化码不正确", 403);
  }
  try {
    await setPassword(b.password ?? "");
  } catch (e) {
    return fail(e instanceof Error ? e.message : "设置失败");
  }
  rl.ok();
  await clearSetupCode();
  if (typeof b.publicMode === "boolean") await saveSettings({ publicMode: b.publicMode });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSession(), cookieOptions(req));
  return res;
}
