"use client";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Switch } from "./ui/input";
import { BookmarkPlusIcon, CheckIcon } from "./Icons";

/* 导入 / 导出 / 书签小工具 (v0.5.0) — shared by 设置 → 导入导出 and the AI 助手 chat */

export interface ImportPreview {
  token: string;
  total: number;
  fresh: number;
  duplicates: number;
  invalid: number;
  sites: number;
  contents: number;
  categories: { name: string; kind: "site" | "content"; count: number; exists: boolean }[];
  aiAvailable: boolean;
}
export interface ImportJob {
  id: string;
  phase: "classify" | "write" | "done" | "error";
  done: number;
  total: number;
  created: { sites: number; contents: number; categories: number };
  usedAi: boolean;
  error?: string;
}

export async function uploadBookmarks(file: File): Promise<ImportPreview> {
  if (file.size > 30 * 1024 * 1024) throw new Error("文件太大（最大 30 MB）");
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch("/api/import/preview", { method: "POST", body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `请求失败（${res.status}）`, res.status);
  return data as ImportPreview;
}

/** start the import and follow it until it is finished */
export function useImport(onDone?: (j: ImportJob) => void) {
  const [job, setJob] = useState<ImportJob | null>(null);
  const [err, setErr] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = async (token: string, ai: boolean) => {
    setErr("");
    try {
      let j = await api<ImportJob>("/api/import/run", { body: { token, ai } });
      setJob(j);
      const poll = async () => {
        try {
          j = await api<ImportJob>(`/api/import/status?id=${j.id}`);
          setJob(j);
          if (j.phase === "done" || j.phase === "error") {
            if (j.phase === "error") setErr(j.error ?? "导入失败");
            else done.current?.(j);
            return;
          }
        } catch (e) {
          setErr(e instanceof Error ? e.message : "导入失败");
          return;
        }
        timer.current = setTimeout(poll, 400);
      };
      timer.current = setTimeout(poll, 250);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "导入失败");
    }
  };
  const reset = () => {
    clearTimeout(timer.current);
    setJob(null);
    setErr("");
  };
  return { job, err, start, reset };
}

export function ImportPreviewView({ p, job, err, onStart, onCancel, compact }: { p: ImportPreview; job: ImportJob | null; err?: string; onStart: (ai: boolean) => void; onCancel?: () => void; compact?: boolean }) {
  const [ai, setAi] = useState(p.aiAvailable);
  const [busy, setBusy] = useState(false);
  const pct = job ? (job.phase === "done" ? 100 : Math.round((job.done / Math.max(1, job.total)) * 100)) : 0;
  const cats = compact ? p.categories.slice(0, 8) : p.categories.slice(0, 40);
  return (
    <div className={cn("imp", compact && "compact")}>
      <div className="imp-stats">
        <span><b>{p.fresh}</b>新书签</span>
        <span><b>{p.duplicates}</b>已存在</span>
        <span><b>{p.sites}</b>站点</span>
        <span><b>{p.contents}</b>收藏</span>
      </div>
      {cats.length > 0 && (
        <div className="imp-cats">
          {cats.map((c) => (
            <span key={c.kind + c.name} className={cn("imp-cat", !c.exists && "new")}>
              {c.name}
              <small>{c.kind === "site" ? "站点" : "收藏"} · {c.count}</small>
            </span>
          ))}
          {p.categories.length > cats.length && <span className="imp-cat more">+{p.categories.length - cats.length}</span>}
        </div>
      )}
      {job?.phase === "done" ? (
        <p className="imp-done"><CheckIcon /> 已导入 {job.created.sites} 个站点、{job.created.contents} 条收藏{job.created.categories ? `，新建 ${job.created.categories} 个分类` : ""}</p>
      ) : job || busy ? (
        <div className="imp-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="导入进度">
          <i style={{ width: `${pct}%` }} />
          <span>{job?.phase === "classify" ? "AI 分类" : "写入"} {pct}%</span>
        </div>
      ) : (
        <div className="imp-acts">
          {p.aiAvailable && (
            <label className="imp-ai">
              <Switch checked={ai} onChange={setAi} label="用 AI 区分站点和收藏" />
              <span>AI 区分站点和收藏</span>
            </label>
          )}
          {onCancel && <Button className="sm" onClick={onCancel}>取消</Button>}
          <Button className="sm" variant="primary" disabled={!p.fresh} onClick={() => (setBusy(true), onStart(ai && p.aiAvailable))}>
            导入 {p.fresh} 条
          </Button>
        </div>
      )}
      {err && <p className="f-err" role="alert">{err}</p>}
    </div>
  );
}

export const bookmarkletCode = (origin: string) =>
  `javascript:(function(){var u='${origin}/save?u='+encodeURIComponent(location.href)+'&t='+encodeURIComponent(document.title);var w=window.open(u,'nocta_save','width=440,height=600,resizable=yes,scrollbars=yes');if(!w)location.href=u;})();`;

/** the drag-to-bookmark-bar link. React refuses javascript: hrefs, so the attribute is set on the element */
export function BookmarkletLink({ className }: { className?: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    ref.current?.setAttribute("href", bookmarkletCode(location.origin));
  }, []);
  return (
    <a ref={ref} className={cn("bmk", className)} onClick={(e) => e.preventDefault()} draggable title="存到夜航">
      <BookmarkPlusIcon /> 存到夜航
    </a>
  );
}
