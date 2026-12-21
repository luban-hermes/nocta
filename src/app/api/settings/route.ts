import { requireAdmin, passwordSource } from "@/lib/auth";
import { body, fail, json } from "@/lib/http";
import { DEFS, getSettings, publicSettings, saveSettings, type SettingKey } from "@/lib/settings";
import { retryMissingIcons } from "@/lib/icons";

export const dynamic = "force-dynamic";

export async function GET() {
  const deny = await requireAdmin();
  if (deny) return deny;
  return json({ ...(await publicSettings()), password: await passwordSource() }, { headers: { "cache-control": "no-store" } });
}

/** partial update; secret fields: omit = keep, "" = clear */
export async function PATCH(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<Record<string, unknown>>(req);
  const patch: Partial<Record<SettingKey, unknown>> = {};
  for (const k of Object.keys(DEFS) as SettingKey[]) if (k in b) patch[k] = b[k];
  const before = await getSettings();
  const netKey = (x: typeof before) => `${x.allowPrivateFetch}\n${x.privateWhitelist}\n${x.fetchProxyMode}\n${x.fetchProxyUrl}`;
  const was = netKey(before);
  try {
    await saveSettings(patch);
    // v0.6.2: network-fetch settings changed → bookmarks still without an icon are tried again now
    if (netKey(await getSettings()) !== was) void retryMissingIcons();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "保存失败");
  }
  return json({ ...(await publicSettings()), password: await passwordSource() });
}
