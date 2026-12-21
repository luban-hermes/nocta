"use client";
import { motion } from "framer-motion";
import { useMemo, useState } from "react";
import type { CategoryDTO, ContentDTO, SiteDTO } from "@/lib/types";
import { api } from "@/lib/client";
import { BrandOrb } from "./NoctaApp";
import { Button } from "./ui/button";
import { Input, Select } from "./ui/input";
import { ToastProvider } from "./ui/toast";
import { Tile } from "./Cards";
import { CheckIcon } from "./Icons";

type Kind = "auto" | "site" | "content";
type Res = ({ kind: "site"; site: SiteDTO } | { kind: "content"; content: ContentDTO }) & { existing?: boolean; fetched?: boolean };

const KINDS: { id: Kind; label: string }[] = [
  { id: "auto", label: "自动" },
  { id: "site", label: "站点" },
  { id: "content", label: "收藏" },
];

/** 书签小工具 window (v0.5.0): the page the bookmarklet was clicked on, saved as 站点 or 内容 */
export function SaveForm(props: { url: string; title: string; categories: CategoryDTO[]; aiEnabled: boolean }) {
  return (
    <ToastProvider>
      <Save {...props} />
    </ToastProvider>
  );
}

function Save({ url, title: t0, categories }: { url: string; title: string; categories: CategoryDTO[]; aiEnabled: boolean }) {
  const [title, setTitle] = useState(t0);
  const [kind, setKind] = useState<Kind>("auto");
  const [cat, setCat] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Res | null>(null);
  const cats = useMemo(() => categories.filter((c) => c.kind === kind), [categories, kind]);
  const valid = /^https?:\/\//i.test(url);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const r = await api<Res>("/api/add", { body: { url, title, dedupe: true, ...(kind !== "auto" ? { as: kind } : {}), ...(kind !== "auto" && cat ? { categoryId: cat } : {}) } });
      setRes(r);
      if (window.opener && !r.existing) setTimeout(() => window.close(), 1600);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const item = res ? (res.kind === "site" ? { name: res.site.name, icon: res.site.icon, where: "站点导航" } : { name: res.content.title, icon: res.content.icon, where: "收藏内容" }) : null;

  return (
    <main className="save-wrap">
      <form className="login-card glass save-card" onSubmit={save}>
        <a className="brand save-brand" href="/" aria-label="返回首页">
          <BrandOrb />
          <span>存到夜航</span>
        </a>
        {!valid ? (
          <p className="f-err" role="alert">这个页面不能保存</p>
        ) : item ? (
          <motion.div className="save-done" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
            <span className="save-ok"><CheckIcon size={18} /></span>
            <b>{res!.existing ? "已经收藏过" : `已保存到「${item.where}」`}</b>
            <span className="res-row save-item">
              <Tile src={item.icon} name={item.name} size="sm" />
              <span className="truncate">{item.name}</span>
            </span>
            <div className="save-acts">
              <a className="btn" href="/" target="_blank" rel="noopener">打开夜航</a>
              <Button variant="primary" type="button" onClick={() => (window.opener ? window.close() : history.back())}>完成</Button>
            </div>
          </motion.div>
        ) : (
          <>
            <div className="f-grid">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题" aria-label="标题" autoFocus />
              <p className="save-url" title={url}>{url.replace(/^https?:\/\//, "")}</p>
              <div className="seg" role="group" aria-label="保存为">
                {KINDS.map((k) => (
                  <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => (setKind(k.id), setCat(""))}>
                    {kind === k.id && <motion.span layoutId="save-seg" className="seg-pill" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                    {k.label}
                  </button>
                ))}
              </div>
              {kind !== "auto" && (
                <Select ariaLabel="分类" value={cat} onChange={setCat} options={[{ value: "", label: "自动分类" }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} />
              )}
            </div>
            <p className="f-err" role="alert" style={{ margin: "8px 2px" }}>{err}</p>
            <Button type="submit" variant="primary" loading={busy} style={{ width: "100%", height: 44 }}>保存</Button>
          </>
        )}
      </form>
    </main>
  );
}
