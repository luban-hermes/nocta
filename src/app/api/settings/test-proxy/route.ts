import { requireAdmin } from "@/lib/auth";
import { body, fail, json } from "@/lib/http";
import { parseProxyUrl, stripProxyPassword } from "@/lib/netpolicy";
import { getSettings } from "@/lib/settings";
import { testProxy } from "@/lib/ssrf";

/** v0.6.1: fetch one URL through the proxy in the form (an empty password = the saved one) */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ url?: string; fetchProxyUrl?: string; fetchProxyPassword?: string }>(req);
  const saved = await getSettings();
  const sp = stripProxyPassword(String(b.fetchProxyUrl ?? saved.fetchProxyUrl));
  const password = b.fetchProxyPassword ? String(b.fetchProxyPassword) : sp.password || saved.fetchProxyPassword;
  if (!sp.url || !parseProxyUrl(sp.url)) return fail("代理地址格式不正确");
  const target = String(b.url || "https://www.google.com/favicon.ico").trim();
  if (!/^https?:\/\/\S+$/i.test(target)) return fail("测试网址需以 http(s):// 开头");
  try {
    return json(await testProxy(target, sp.url, password));
  } catch (e) {
    return fail(`代理测试失败：${errText(e)}`, 502);
  }
}

function errText(e: unknown): string {
  const err = e as { name?: string; message?: string; cause?: { message?: string; code?: string } };
  if (err?.name === "AbortError") return "超时";
  const c = err?.cause;
  return (c?.message || c?.code || err?.message || "连接失败").slice(0, 200);
}
