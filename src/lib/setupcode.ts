import "server-only";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { prisma } from "./db";
import { needsSetup } from "./auth";
import { getInternal, setInternal } from "./settings";

/*
 * Setup claim protection (v0.5.0). Until an admin password exists, /setup also asks for a one-time code that is
 * printed to the server's stdout (= `docker logs nocta`) when it starts. Only its SHA-256 is stored
 * (Setting "auth.setupCode"); a new code is generated on every start while the instance is not initialised.
 * Instances that already have a password (or the legacy ADMIN_PASSWORD) never see it.
 */
const KEY = "auth.setupCode";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const digest = (s: string) => createHash("sha256").update("nocta-setup:" + norm(s)).digest("hex");

export async function issueSetupCode() {
  let code = "";
  for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
  await setInternal(KEY, digest(code));
  const line = "=".repeat(56);
  console.log(`\n${line}\n  夜航 Nocta 初始化码 / setup code:  ${shown}\n  打开 /setup，输入这个初始化码并设置管理员密码。\n  Open /setup and enter this code to set the admin password.\n${line}\n`);
  return shown;
}

/** at start-up: a fresh code while the instance is not initialised, none afterwards */
export async function ensureSetupCode() {
  if (await needsSetup()) await issueSetupCode();
  else await prisma.setting.deleteMany({ where: { key: KEY } });
}

export async function checkSetupCode(input: string) {
  const want = await getInternal(KEY);
  if (!want) {
    // no code yet (e.g. the start-up hook did not run): make one now, it is in the log
    await issueSetupCode();
    return false;
  }
  const got = digest(input ?? "");
  return norm(input ?? "").length === 8 && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function clearSetupCode() {
  await prisma.setting.deleteMany({ where: { key: KEY } });
}
