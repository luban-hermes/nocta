"use client";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AppData, CategoryDTO, ContentDTO, MonitorDetail, MonitorDTO, SiteDTO } from "@/lib/types";
import { ago, api, copyText, fmtBytes, fmtRate, fmtUptime, hm, installCommand } from "@/lib/client";
import { Button } from "./ui/button";
import { Field, Input, Select, Textarea, type SelectOption } from "./ui/input";
import { useDialog } from "./ui/dialog";
import { useToast } from "./ui/toast";
import { Cover, Gauge, LinkDot, LinkLatency, STATUS_LABEL, StatusDot, Ticks, Tile } from "./Cards";
import { SortItem, SortList } from "./ui/sortable";
import { openSite, probeAll, siteLinks } from "@/lib/linkprobe";
import { SshFields, emptySsh, sshBody, type SshForm } from "./SshFields";
import { CatIcon, CloseIcon, CopyIcon, GripIcon, PlusIcon, RefreshIcon, UploadIcon, WarnIcon } from "./Icons";

export type DrawerTarget = { type: "site" | "content" | "monitor"; id: string; edit?: boolean } | null;

export function Drawer({ target, data, onClose, refresh }: { target: DrawerTarget; data: AppData; onClose: () => void; refresh: () => Promise<void> }) {
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [target, onClose]);

  const site = target?.type === "site" ? data.sites.find((s) => s.id === target.id) : undefined;
  const content = target?.type === "content" ? data.contents.find((s) => s.id === target.id) : undefined;
  const monitor = target?.type === "monitor" ? data.monitors.find((s) => s.id === target.id) : undefined;
  const open = !!(site || content || monitor);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div key="scrim" className="scrim on" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside
            key="drawer"
            className="drawer glass"
            role="dialog"
            aria-modal="true"
            aria-label="详情"
            initial={{ x: "calc(100% + 40px)" }}
            animate={{ x: 0 }}
            exit={{ x: "calc(100% + 40px)" }}
            transition={{ type: "spring", stiffness: 260, damping: 30 }}
          >
            <button className="d-close" onClick={onClose} aria-label="关闭">
              <CloseIcon />
            </button>
            {site && <SiteView key={site.id} s={site} failover={data.siteFailover} cats={data.categories.filter((c) => c.kind === "site")} admin={data.admin} onClose={onClose} refresh={refresh} />}
            {content && <ContentView key={content.id} startEditing={!!target?.edit} c={content} cats={data.categories.filter((c) => c.kind === "content")} admin={data.admin} onClose={onClose} refresh={refresh} />}
            {monitor && <MonitorView key={monitor.id} m={monitor} admin={data.admin} onClose={onClose} refresh={refresh} />}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h4 className="d-h">{title}</h4>
      {children}
    </>
  );
}

export const catOptions = (cats: CategoryDTO[]): SelectOption[] => [{ value: "", label: "未分类", icon: <CatIcon name="inbox" /> }, ...cats.map((c) => ({ value: c.id, label: c.name, icon: <CatIcon name={c.icon} /> }))];

function useAction(refresh: () => Promise<void>) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState("");
  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, ok?: string) => {
      setBusy(key);
      try {
        await fn();
        await refresh();
        if (ok) toast(ok);
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : "操作失败", "error");
        return false;
      } finally {
        setBusy("");
      }
    },
    [refresh, toast],
  );
  return { busy, run, dialog };
}

/* ---------------- site ---------------- */
type LinkRow = { key: string; url: string; note: string };
let rowSeq = 0;
const toRows = (s: SiteDTO): LinkRow[] => siteLinks(s).map((l) => ({ key: `r${rowSeq++}`, url: l.url, note: l.note }));

/** ordered link list (item 13): first row = primary; drag a row to the top to make it the primary */
function LinksEditor({ rows, setRows }: { rows: LinkRow[]; setRows: (r: LinkRow[]) => void }) {
  const upd = (k: string, patch: Partial<LinkRow>) => setRows(rows.map((r) => (r.key === k ? { ...r, ...patch } : r)));
  const row = (r: LinkRow, i: number, h: Record<string, unknown> = {}) => (
    <div className="lk-row">
      <button type="button" className="grip" aria-label={`拖动排序：链接 ${i + 1}`} {...h}><GripIcon /></button>
      <LinkDot url={r.url} />
      <Input value={r.url} onChange={(e) => upd(r.key, { url: e.target.value })} placeholder="https://" spellCheck={false} aria-label={i === 0 ? "主链接" : `备用链接 ${i}`} />
      <Input className="lk-note" value={r.note} onChange={(e) => upd(r.key, { note: e.target.value })} placeholder={i === 0 ? "主链接" : "备注"} aria-label="备注" />
      <button type="button" className="icon-btn" aria-label="移除链接" disabled={rows.length < 2} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><CloseIcon /></button>
    </div>
  );
  return (
    <div className="f-row" role="group" aria-label="链接">
      <span>链接</span>
      <div className="lk-list">
        <SortList ids={rows.map((r) => r.key)} enabled axis="y" onReorder={(ids) => setRows(ids.map((id) => rows.find((r) => r.key === id)!))} overlay={(id) => { const i = rows.findIndex((r) => r.key === id); return i >= 0 ? row(rows[i], i) : null; }}>
          {rows.map((r, i) => (
            <SortItem key={r.key} id={r.key}>
              {(h) => row(r, i, h)}
            </SortItem>
          ))}
        </SortList>
        {rows.length < 10 && (
          <button type="button" className="bk-add" onClick={() => setRows([...rows, { key: `r${rowSeq++}`, url: "", note: "" }])}><PlusIcon size={14} /> 备用链接</button>
        )}
      </div>
    </div>
  );
}

function SiteView({ s, cats, admin, failover, onClose, refresh }: { s: SiteDTO; cats: CategoryDTO[]; admin: boolean; failover: boolean; onClose: () => void; refresh: () => Promise<void> }) {
  const { busy, run, dialog } = useAction(refresh);
  const [f, setF] = useState({ name: s.name, description: s.description, categoryId: s.categoryId ?? "", pinned: s.pinned });
  const [rows, setRows] = useState<LinkRow[]>(() => toRows(s));
  const links = siteLinks(s);
  const linkSig = links.map((l) => l.url + "|" + l.note).join(" ");
  useEffect(() => setRows(toRows(s)), [linkSig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (links.length > 1) void probeAll(links.map((l) => l.url));
  }, [linkSig]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="d-scroll">
        <div className="flex items-center gap-3 px-1 pt-2 pr-14">
          <Tile src={s.icon} name={s.name} />
          <div className="min-w-0">
            <h2 className="d-title" style={{ margin: 0 }}>{s.name}</h2>
            <p className="d-src truncate" style={{ margin: 0 }}>{s.url}</p>
          </div>
        </div>
        {admin ? (
          <form className="f-grid mt-6" onSubmit={(e) => { e.preventDefault(); void run("save", () => api(`/api/sites/${s.id}`, { method: "PATCH", body: { ...f, links: rows.filter((r) => r.url.trim()).map((r) => ({ url: r.url, note: r.note })) } }), "已保存"); }}>
            <Field label="名称"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <LinksEditor rows={rows} setRows={setRows} />
            <Field label="描述"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
            <IconEditor kind="site" item={s} refresh={refresh} />
            <div className="f-2">
              <Field label="分类">
                <Select ariaLabel="分类" value={f.categoryId} onChange={(v) => setF({ ...f, categoryId: v })} options={catOptions(cats)} />
              </Field>
              <Field label="置顶">
                <Select ariaLabel="置顶" value={f.pinned ? "1" : "0"} onChange={(v) => setF({ ...f, pinned: v === "1" })} options={[{ value: "0", label: "否" }, { value: "1", label: "是" }]} />
              </Field>
            </div>
            <Button type="submit" variant="primary" loading={busy === "save"}>保存修改</Button>
          </form>
        ) : (
          <>
            {s.description && <p className="d-ai mt-4"><span>{s.description}</span></p>}
            {links.length > 1 && (
              <Section title="链接">
                <ul className="lk-view">
                  {links.map((l) => (
                    <li key={l.url}>
                      <a href={l.url} target="_blank" rel="noopener noreferrer">
                        <LinkDot url={l.url} />
                        <span className="lk-u">{l.note || l.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
                        <LinkLatency url={l.url} />
                      </a>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </>
        )}
      </div>
      <div className="d-actions" style={{ gridTemplateColumns: admin ? "1fr 1fr" : "1fr" }}>
        <a
          className="btn pri"
          href={s.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            if (!failover || links.length < 2 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            void openSite(links.map((l) => l.url));
          }}
        >
          打开网站
        </a>
        {admin && (
          <Button variant="danger" loading={busy === "del"} onClick={async () => (await dialog.confirm({ title: `删除站点「${s.name}」？`, message: "删除后无法恢复。", danger: true })) && run("del", () => api(`/api/sites/${s.id}`, { method: "DELETE" }), "已删除").then((ok) => ok && onClose())}>删除</Button>
        )}
      </div>
    </>
  );
}

/* ---------------- icon editor (upload / URL / re-fetch) ---------------- */
function IconEditor({ kind, item, refresh }: { kind: "site" | "content"; item: SiteDTO | ContentDTO; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [url, setUrl] = useState(item.iconCustom ? item.favicon : "");
  const [busy, setBusy] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const call = async (key: string, init: RequestInit, ok: string) => {
    setBusy(key);
    try {
      const res = await fetch(`/api/icon/${kind}/${item.id}`, { method: "POST", ...init });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((j as { error?: string }).error ?? "图标更新失败");
      await refresh();
      toast(ok);
    } catch (e) {
      toast(e instanceof Error ? e.message : "图标更新失败", "error");
    } finally {
      setBusy("");
    }
  };
  const name = "name" in item ? item.name : item.domain;
  return (
    <div className="f-row" role="group" aria-label="图标">
      <span>图标</span>
      <div className="icon-ed">
        <Tile src={item.icon} name={name} />
        <div className="icon-ed__r">
          <div className="icon-ed__row">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="图片地址 https://…/logo.png" aria-label="图标地址" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), url.trim() && call("url", { headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) }, "已使用该图标"))} />
            <Button type="button" loading={busy === "url"} disabled={!url.trim()} onClick={() => call("url", { headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) }, "已使用该图标")}>使用</Button>
          </div>
          <div className="icon-ed__row">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,.ico" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { const fd = new FormData(); fd.append("file", f); void call("up", { body: fd }, "图标已上传"); } }} />
            <Button type="button" loading={busy === "up"} onClick={() => fileRef.current?.click()}><UploadIcon /> 上传图片</Button>
            <Button type="button" loading={busy === "re"} onClick={() => call("re", { headers: { "content-type": "application/json" }, body: JSON.stringify({ refetch: true }) }, "已重新抓取图标")}><RefreshIcon /> 重新抓取</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------- content ---------------- */
function ContentView({ c, cats, admin, onClose, refresh, startEditing }: { startEditing?: boolean; c: ContentDTO; cats: CategoryDTO[]; admin: boolean; onClose: () => void; refresh: () => Promise<void> }) {
  const { busy, run, dialog } = useAction(refresh);
  const [editing, setEditing] = useState(!!startEditing && admin);
  const [f, setF] = useState({ title: c.title, summary: c.summary, tags: c.tags.join(", "), categoryId: c.categoryId ?? "", cover: c.cover });
  const [note, setNote] = useState(c.note);
  const [saved, setSaved] = useState("");
  return (
    <>
      <div className="d-scroll">
        <Cover c={c} className="d-cover" />
        <h2 className="d-title">{c.title}</h2>
        <p className="d-src"><Tile src={c.icon} name={c.domain} size="xs" /> {c.domain} · 收藏于 {ago(c.createdAt)}</p>
        {editing && admin ? (
          <form className="f-grid mt-5" onSubmit={(e) => { e.preventDefault(); void run("save", () => api(`/api/contents/${c.id}`, { method: "PATCH", body: f }), "已保存").then((ok) => ok && setEditing(false)); }}>
            <Field label="标题"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label="摘要"><Textarea value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
            <Field label="标签（逗号分隔）"><Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
            <Field label="封面图地址"><Input value={f.cover} onChange={(e) => setF({ ...f, cover: e.target.value })} /></Field>
            <IconEditor kind="content" item={c} refresh={refresh} />
            <Field label="分类">
              <Select ariaLabel="分类" value={f.categoryId} onChange={(v) => setF({ ...f, categoryId: v })} options={catOptions(cats)} />
            </Field>
            <div className="f-2">
              <Button type="button" onClick={() => setEditing(false)}>取消</Button>
              <Button type="submit" variant="primary" loading={busy === "save"}>保存</Button>
            </div>
          </form>
        ) : (
          <>
            {c.summary && (
              <div className="d-ai">
                {c.aiSummary && <span className="ai-label" style={{ marginTop: 0 }}>AI 摘要</span>}
                <p>{c.summary}</p>
              </div>
            )}
            {c.tags.length > 0 && <div className="tags">{c.tags.map((t) => <span className="tag" key={t}>#{t}</span>)}</div>}
            {admin && (
              <Section title="笔记">
                <textarea className="d-note" value={note} placeholder="写点想法…" onChange={(e) => setNote(e.target.value)} onBlur={() => note !== c.note && api(`/api/contents/${c.id}`, { method: "PATCH", body: { note } }).then(() => { setSaved("已保存"); void refresh(); })} />
                <p className="d-saved">{saved}</p>
              </Section>
            )}
          </>
        )}
      </div>
      <div className="d-actions" style={{ gridTemplateColumns: admin ? undefined : "1fr" }}>
        <a className="btn pri" href={c.url} target="_blank" rel="noopener noreferrer" onClick={() => admin && !c.read && api(`/api/contents/${c.id}`, { method: "PATCH", body: { read: true } }).then(refresh)}>打开原文</a>
        {admin && (
          <>
            <Button loading={busy === "read"} onClick={() => run("read", () => api(`/api/contents/${c.id}`, { method: "PATCH", body: { read: !c.read } }), c.read ? "已标为未读" : "已标为已读")}>{c.read ? "标为未读" : "标记已读"}</Button>
            <Button onClick={() => setEditing((v) => !v)}>编辑</Button>
            <Button variant="danger" loading={busy === "del"} onClick={async () => (await dialog.confirm({ title: "删除这条收藏？", message: c.title, danger: true })) && run("del", () => api(`/api/contents/${c.id}`, { method: "DELETE" }), "已删除").then((ok) => ok && onClose())}>删除</Button>
          </>
        )}
      </div>
    </>
  );
}

/* ---------------- monitor ---------------- */
function LineChart({ title, value, points, unit = "", max }: { title: string; value: string; points: { t: string; v: number }[]; unit?: string; max?: number }) {
  const W = 460, H = 120;
  if (points.length < 2)
    return (
      <div className="x-dchart">
        <p><span>{title}</span><b>{value}</b></p>
        <div style={{ height: 60, display: "grid", placeItems: "center", fontSize: 12, color: "var(--text3)" }}>数据不足，稍后再看</div>
      </div>
    );
  const vmax = max ?? Math.max(...points.map((p) => p.v), 1) * 1.15;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, H - 14 - (p.v / vmax) * (H - 24)] as const);
  const d = "M" + xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L");
  return (
    <div className="x-dchart">
      <p><span>{title}</span><b>{value}</b></p>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {[0.25, 0.5, 0.75].map((k) => <line key={k} className="gl" x1="0" x2={W} y1={(H - 14) * k} y2={(H - 14) * k} />)}
        <path className="ar" d={`${d}L${W},${H - 14}L0,${H - 14}Z`} />
        <path className="ln" d={d} />
        <text className="lb" x="0" y={H - 1}>{hm(points[0].t)}</text>
        <text className="lb" x={W} y={H - 1} textAnchor="end">{hm(points[points.length - 1].t)}</text>
        <text className="lb" x={W} y="10" textAnchor="end">{Math.round(vmax)}{unit}</text>
      </svg>
    </div>
  );
}

function downsample<T>(arr: T[], n = 120) {
  if (arr.length <= n) return arr;
  const step = arr.length / n;
  return Array.from({ length: n }, (_, i) => arr[Math.floor(i * step)]);
}

function MonitorView({ m, admin, onClose, refresh }: { m: MonitorDTO; admin: boolean; onClose: () => void; refresh: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run, dialog } = useAction(refresh);
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const sshMon = m.kind === "server" && m.mode === "ssh";
  // an SSH monitor without credentials (e.g. created by the AI 助手) opens straight in the form
  const [editing, setEditing] = useState(admin && sshMon && !!m.ssh && !(m.sshAuth === "key" ? m.ssh.key : m.ssh.password));
  const [ssh, setSsh] = useState<SshForm>(emptySsh(m.kind === "server" && m.mode !== "ssh" ? "agent" : "ssh", m.sshAuth ?? "password"));
  const [f, setF] = useState({ name: m.name, url: m.url, interval: m.interval, expectStatus: m.expectStatus ?? "", timeoutMs: m.timeoutMs, method: m.method, host: m.host, port: m.port, sshUser: m.sshUser });
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(location.origin), []);

  const load = useCallback(() => api<MonitorDetail>(`/api/monitors/${m.id}`).then(setDetail).catch(() => {}), [m.id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => !document.hidden && load(), 15000);
    return () => clearInterval(t);
  }, [load, m.lastCheckedAt, m.lastReportAt]);

  const events = (detail?.checks ?? []).filter((c, i, a) => i === 0 || c.ok !== a[i - 1].ok).slice(-12).reverse();
  const cmd = m.token && origin ? installCommand(origin, m.token) : "";
  const sshCmd = `ssh ${m.sshUser}@${m.host}${m.port !== 22 ? ` -p ${m.port}` : ""}`;

  return (
    <>
      <div className="d-scroll">
        <div className="px-1 pt-2 pr-14">
          <p className="d-src"><StatusDot status={m.status} /> {STATUS_LABEL[m.status]} · {m.kind === "server" ? "服务器" : "HTTP 监控"}</p>
          <h2 className="d-title" style={{ marginTop: 8 }}>{m.name}</h2>
          <p className="d-src truncate">{m.kind === "server" ? `${m.sshUser}@${m.host}:${m.port}` : m.url}</p>
          {m.alert && <p className="x-mon__alert" style={{ margin: "10px 4px 0" }}><WarnIcon /> {m.alert}</p>}
        </div>

        {editing && admin ? (
          <form
            className="f-grid mt-5"
            onSubmit={(e) => {
              e.preventDefault();
              const body = m.kind === "server" ? { name: f.name, interval: Number(f.interval), host: f.host, port: Number(f.port), sshUser: f.sshUser, ...sshBody(ssh) } : { name: f.name, url: f.url, interval: Number(f.interval), expectStatus: f.expectStatus === "" ? null : Number(f.expectStatus), timeoutMs: Number(f.timeoutMs), method: f.method };
              void run("save", () => api(`/api/monitors/${m.id}`, { method: "PATCH", body }), "已保存").then((ok) => ok && (setEditing(false), setSsh((v) => ({ ...v, sshPassword: "", sshKey: "", sshPassphrase: "" }))));
            }}
          >
            <Field label="名称"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            {m.kind === "http" ? (
              <>
                <Field label="地址"><Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
                <div className="f-2">
                  <Field label="检查间隔（秒）"><Input type="number" min={10} value={f.interval} onChange={(e) => setF({ ...f, interval: Number(e.target.value) })} /></Field>
                  <Field label="超时（毫秒）"><Input type="number" min={1000} value={f.timeoutMs} onChange={(e) => setF({ ...f, timeoutMs: Number(e.target.value) })} /></Field>
                  <Field label="期望状态码"><Input type="number" placeholder="200" value={f.expectStatus} onChange={(e) => setF({ ...f, expectStatus: e.target.value })} /></Field>
                  <Field label="方法"><Select ariaLabel="方法" value={f.method} onChange={(v) => setF({ ...f, method: v })} options={[{ value: "GET", label: "GET" }, { value: "HEAD", label: "HEAD" }]} /></Field>
                </div>
              </>
            ) : (
              <div className="f-2">
                <Field label="主机"><Input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} /></Field>
                <Field label="SSH 端口"><Input type="number" value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} /></Field>
                <Field label="SSH 用户"><Input value={f.sshUser} onChange={(e) => setF({ ...f, sshUser: e.target.value })} /></Field>
                <Field label={ssh.mode === "ssh" ? "检查间隔（秒）" : "上报间隔（秒）"}><Input type="number" min={10} value={f.interval} onChange={(e) => setF({ ...f, interval: Number(e.target.value) })} /></Field>
              </div>
            )}
            {m.kind === "server" && (
              <SshFields v={ssh} set={setSsh} saved={m.ssh} target={() => ({ id: m.id, host: f.host, port: Number(f.port), user: f.sshUser })} />
            )}
            {m.kind === "server" && ssh.mode === "ssh" && m.ssh?.hostKey && (
              <Field label="主机密钥">
                <div className="f-2">
                  <code className="truncate" title={m.ssh.hostKey} style={{ fontSize: 12, alignSelf: "center" }}>{m.ssh.hostKey}</code>
                  <Button type="button" loading={busy === "trust"} onClick={async () => (await dialog.confirm({ title: "重新信任主机密钥？", message: "下次连接时记住服务器出示的新密钥。", confirmText: "重新信任" })) && run("trust", () => api(`/api/monitors/${m.id}`, { method: "PATCH", body: { resetHostKey: true } }), "已重新信任")}>重新信任</Button>
                </div>
              </Field>
            )}
            <div className="f-2">
              <Button type="button" onClick={() => setEditing(false)}>取消</Button>
              <Button type="submit" variant="primary" loading={busy === "save"}>保存</Button>
            </div>
          </form>
        ) : m.kind === "server" ? (
          <>
            <div className="x-gauges" style={{ justifyContent: "space-around", marginTop: 20 }}>
              <Gauge label="CPU" value={m.cpu} />
              <Gauge label={`内存 ${m.memTotal ? fmtBytes(m.memTotal, 0) : ""}`} value={m.mem} />
              <Gauge label={`磁盘 ${m.diskTotal ? fmtBytes(m.diskTotal, 0) : ""}`} value={m.disk} />
            </div>
            <Section title="近 24 小时">
              <div className="grid gap-3">
                <LineChart title="CPU" value={m.cpu != null ? `${m.cpu}%` : "—"} unit="%" max={100} points={downsample(detail?.metrics ?? []).map((x) => ({ t: x.createdAt, v: x.cpu }))} />
                <LineChart title="内存" value={m.mem != null ? `${m.mem}%` : "—"} unit="%" max={100} points={downsample(detail?.metrics ?? []).map((x) => ({ t: x.createdAt, v: x.mem }))} />
                <LineChart title="网络下行" value={fmtRate(m.rxRate)} points={downsample(detail?.metrics ?? []).map((x) => ({ t: x.createdAt, v: x.rxRate / 1024 }))} unit="K" />
              </div>
            </Section>
            <Section title="主机信息">
              <div className="kv-list">
                <div><span>主机名</span><b>{m.hostname || "—"}</b></div>
                <div><span>系统</span><b>{m.os || "—"}</b></div>
                <div><span>运行时间</span><b>{fmtUptime(m.uptime)}</b></div>
                <div><span>负载</span><b>{m.load || "—"}</b></div>
                <div><span>网络</span><b className="rate">下行 {fmtRate(m.rxRate)} · 上行 {fmtRate(m.txRate)}</b></div>
                <div><span>最后上报</span><b>{ago(m.lastReportAt)}</b></div>
              </div>
            </Section>
            {admin && !sshMon && (
              <Section title="安装探针">
                <p style={{ fontSize: 13, color: "var(--text3)", margin: "0 4px 8px" }}>在服务器上运行</p>
                <pre className="code">{cmd || "加载中…"}</pre>
                <div className="f-2 mt-2">
                  <Button onClick={() => copyText(cmd).then(() => toast("已复制安装命令"))}><CopyIcon /> 复制安装命令</Button>
                  <Button loading={busy === "rot"} onClick={async () => (await dialog.confirm({ title: "重置探针令牌？", message: "重置后旧探针将无法上报，需要在服务器上重新安装。", confirmText: "重置", danger: true })) && run("rot", () => api(`/api/monitors/${m.id}`, { method: "PATCH", body: { rotateToken: true } }), "已重置令牌")}>重置令牌</Button>
                </div>
              </Section>
            )}
          </>
        ) : (
          <>
            <div className="x-kv" style={{ marginTop: 18 }}>
              <div><small>状态码</small><b className={m.lastStatus != null && m.lastStatus < 400 ? "ok" : "bad"}>{m.lastStatus ?? "—"}</b></div>
              <div><small>响应</small><b>{m.lastLatency != null ? `${m.lastLatency}ms` : "—"}</b></div>
              <div><small>SSL 剩余</small><b>{m.sslDays != null ? `${m.sslDays} 天` : "—"}</b></div>
            </div>
            <Section title="24 小时可用性">
              <Ticks ticks={m.ticks} />
              <div className="x-tickcap"><span>{m.uptime24h != null ? `可用率 ${m.uptime24h}%` : "暂无数据"}</span><b>每 {m.interval} 秒 · 上次 {ago(m.lastCheckedAt)}</b></div>
            </Section>
            <Section title="响应时间">
              <LineChart title="毫秒" value={m.lastLatency != null ? `${m.lastLatency}ms` : "—"} unit="ms" points={downsample((detail?.checks ?? []).filter((c) => c.latency != null)).map((c) => ({ t: c.createdAt, v: c.latency! }))} />
            </Section>
            <Section title="状态变化">
              {events.length ? (
                <ul className="x-events">
                  {events.map((e, i) => (
                    <li key={i}><time>{hm(e.createdAt)}</time><StatusDot status={e.ok ? "up" : "down"} /> {e.ok ? `恢复正常 · ${e.status}` : `故障 · ${e.error || e.status}`}</li>
                  ))}
                </ul>
              ) : (
                <p style={{ fontSize: 13, color: "var(--text3)", margin: "0 4px" }}>暂无记录</p>
              )}
            </Section>
          </>
        )}
      </div>
      {admin && (
        <div className="d-actions">
          {sshMon ? (
            <Button variant="primary" loading={busy === "check"} onClick={() => run("check", async () => { const r = await api<{ ok: boolean; error?: string }>(`/api/monitors/${m.id}/check`, { method: "POST" }); await load(); if (!r.ok) throw new Error(r.error || "连接失败"); }, "检查完成")}>立即检查</Button>
          ) : m.kind === "http" ? (
            <Button variant="primary" loading={busy === "check"} onClick={() => run("check", () => api(`/api/monitors/${m.id}/check`, { method: "POST" }).then(load), "检查完成")}>立即检查</Button>
          ) : (
            <Button variant="primary" onClick={() => copyText(sshCmd).then(() => toast("已复制 SSH 命令"))}>复制 SSH</Button>
          )}
          <Button loading={busy === "pause"} onClick={() => run("pause", () => api(`/api/monitors/${m.id}`, { method: "PATCH", body: { paused: !m.paused } }), m.paused ? "已恢复监控" : "已暂停监控")}>{m.paused ? "恢复监控" : "暂停监控"}</Button>
          <Button onClick={() => setEditing((v) => !v)}>编辑</Button>
          <Button variant="danger" loading={busy === "del"} onClick={async () => (await dialog.confirm({ title: `删除监控「${m.name}」？`, message: "监控及其全部历史数据都会被删除。", danger: true })) && run("del", () => api(`/api/monitors/${m.id}`, { method: "DELETE" }), "已删除").then((ok) => ok && onClose())}>删除</Button>
        </div>
      )}
    </>
  );
}
