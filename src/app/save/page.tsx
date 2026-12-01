import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAdmin, needsSetup } from "@/lib/auth";
import { loadCategories } from "@/lib/data";
import { getSettings } from "@/lib/settings";
import { SaveForm } from "@/components/SaveForm";

export const metadata: Metadata = { title: "存到夜航" };
export const dynamic = "force-dynamic";

/** 书签小工具 (v0.5.0): the bookmarklet opens /save?u=<url>&t=<title> in a small window */
export default async function SavePage({ searchParams }: { searchParams: Promise<{ u?: string; t?: string }> }) {
  const { u = "", t = "" } = await searchParams;
  if (await needsSetup()) redirect("/setup");
  if (!(await isAdmin())) redirect(`/login?next=${encodeURIComponent(`/save?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`)}`);
  const [cats, s] = await Promise.all([loadCategories(), getSettings()]);
  return <SaveForm url={u.slice(0, 2000)} title={t.slice(0, 300)} categories={cats} aiEnabled={s.aiEnabled} />;
}
