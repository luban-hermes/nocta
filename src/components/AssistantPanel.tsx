"use client";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AgentCard, AgentEffect, AgentReply } from "@/lib/agent-types";
import type { ContentDTO, MonitorDTO, SiteDTO } from "@/lib/types";
import { api, copyText, installCommand } from "@/lib/client";
import { cn } from "@/lib/utils";
import { useToast } from "./ui/toast";
import { Button } from "./ui/button";
import { Switch } from "./ui/input";
import { CheckIcon, CloseIcon, DownloadIcon, HistoryIcon, PaperclipIcon, PlusIcon, SendIcon, SparkIcon, TrashIcon } from "./Icons";
import { useDialog } from "./ui/dialog";
import { StatusDot, Tile } from "./Cards";
import { BookmarkletLink, uploadBookmarks, type ImportJob, type ImportPreview } from "./ImportFlow";

export type ChatMsg = { id: number; me: boolean; text: string; cards?: AgentCard[]; file?: string };
type SessionRow = { id: string; title: string; updatedAt: string };
type StoredMsg = { id: string; role: "user" | "assistant"; content: string; cards: AgentCard[]; file?: string };
const GREET = "粘贴网址、SSH 或 API，或者直接告诉我要做什么";
const LAST = "nocta.chat";
const when = (iso: string) => {
  const d = new Date(iso);
  const now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
};
type Attach = { token: string; name: string; fresh: number };

const CHIPS_ADMIN = [
  { label: "收藏一个网址", q: "https://excalidraw.com" },
  { label: "添加服务器监控", q: "ssh root@203.0.113.50 -p 2222" },
  { label: "导出书签", q: "导出全部书签" },
];
const CHIPS_GUEST = [{ label: "开发相关", q: "开发" }];

interface Props {
  msgs: ChatMsg[];
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  admin: boolean;
  aiEnabled: boolean;
  onClose: () => void;
  onEffects: (e: AgentEffect[]) => void;
  onOpenItem: (type: "content" | "monitor", id: string) => void;
  sessionId: string | null | undefined;
  setSessionId: (id: string | null) => void;
}

export function AssistantPanel({ msgs, setMsgs, admin, onClose, onEffects, onOpenItem, sessionId, setSessionId }: Props) {
  const toast = useToast();
  const dialog = useDialog();
  const [list, setList] = useState<SessionRow[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [att, setAtt] = useState<Attach | null>(null);
  const [attBusy, setAttBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(Date.now());
  const id = () => ++nextId.current;

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, busy]);
  useEffect(() => {
    const t = setTimeout(() => taRef.current?.focus(), 200);
    return () => clearTimeout(t);
  }, []);

  const push = (m: Omit<ChatMsg, "id">) => setMsgs((list) => [...list, { ...m, id: id() }]);

  /* v0.6.0: the admin's conversations are stored on the server */
  const pick = (sid: string | null) => {
    setSessionId(sid);
    try {
      if (sid) localStorage.setItem(LAST, sid);
      else localStorage.removeItem(LAST);
    } catch {}
  };
  const fresh = () => {
    pick(null);
    setList(null);
    setMsgs([{ id: 0, me: false, text: GREET }]);
    taRef.current?.focus();
  };
  const open = async (sid: string) => {
    try {
      const r = await api<{ items: StoredMsg[] }>(`/api/assistant/sessions/${sid}`);
      pick(sid);
      setList(null);
      setMsgs([{ id: 0, me: false, text: GREET }, ...r.items.map((m) => ({ id: id(), me: m.role === "user", text: m.content, cards: m.cards?.length ? m.cards : undefined, file: m.file }))]);
    } catch {
      fresh();
    }
  };
  const showList = async () => {
    if (list) return setList(null);
    try {
      setList((await api<{ items: SessionRow[] }>("/api/assistant/sessions")).items);
    } catch (e) {
      toast(e instanceof Error ? e.message : "无法读取对话", "error");
    }
  };
  const remove = async (row: SessionRow) => {
    if (!(await dialog.confirm({ title: "删除这个对话？", message: row.title, danger: true, confirmText: "删除" }))) return;
    try {
      await api(`/api/assistant/sessions/${row.id}`, { method: "DELETE" });
      setList((l) => l?.filter((x) => x.id !== row.id) ?? null);
      if (row.id === sessionId) {
        pick(null);
        setMsgs([{ id: 0, me: false, text: GREET }]);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "删除失败", "error");
    }
  };
  // first open after a page load: continue the last conversation
  useEffect(() => {
    if (!admin || sessionId !== undefined) return;
    let last = "";
    try {
      last = localStorage.getItem(LAST) ?? "";
    } catch {}
    if (last) void open(last);
    else setSessionId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const apply = (r: AgentReply) => {
    if (r.effects?.length) onEffects(r.effects);
  };

  const attach = async (f: File | undefined) => {
    if (!f) return;
    if (!admin) return toast("导入需要管理员登录", "error");
    if (!/\.html?$/i.test(f.name) && f.type !== "text/html") return toast("请选择浏览器导出的书签 HTML 文件", "error");
    setAttBusy(true);
    try {
      const p: ImportPreview = await uploadBookmarks(f);
      setAtt({ token: p.token, name: f.name, fresh: p.fresh });
      if (!text.trim()) setText("导入这个书签文件");
      taRef.current?.focus();
    } catch (e) {
      toast(e instanceof Error ? e.message : "无法读取文件", "error");
    } finally {
      setAttBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const send = async (q: string) => {
    q = q.trim();
    if ((!q && !att) || busy) return;
    const a = att;
    setList(null);
    setText("");
    setAtt(null);
    // visitors keep the chat in the page; the admin's history is read on the server (v0.6.0)
    const history = admin ? undefined : msgs.slice(-10).filter((m) => m.id !== 0 && m.text).map((m) => ({ role: m.me ? "user" : "assistant", content: m.text }));
    push({ me: true, text: q || "导入这个书签文件", file: a?.name });
    setBusy(true);
    try {
      const r = await api<AgentReply>("/api/assistant", { body: { message: q, history, ...(admin && sessionId ? { sessionId } : {}), ...(a ? { attachment: { token: a.token, name: a.name } } : {}) } });
      push({ me: false, text: r.reply, cards: r.cards });
      if (r.sessionId && r.sessionId !== sessionId) pick(r.sessionId);
      apply(r);
    } catch (e) {
      push({ me: false, text: e instanceof Error ? e.message : "出错了" });
    } finally {
      setBusy(false);
    }
  };

  /** the answer to a confirm card replaces nothing: it is added below, the card shows its outcome */
  const answer = async (msgId: number, card: Extract<AgentCard, { type: "confirm" }>, approve: boolean, opts: { ai?: boolean } = {}) => {
    const r = await api<AgentReply>("/api/assistant/confirm", { body: { id: card.id, approve, ...opts, ...(admin && sessionId ? { sessionId } : {}) } });
    apply(r);
    if (approve || r.cards.length) push({ me: false, text: r.reply, cards: r.cards });
    setMsgs((list) => list.map((m) => (m.id === msgId ? { ...m, cards: m.cards?.map((c) => (c.type === "confirm" && c.id === card.id ? { ...c, state: approve ? "done" : "cancelled" } as AgentCard : c)) } : m)));
  };

  const chips = admin ? CHIPS_ADMIN : CHIPS_GUEST;
  return (
    <div
      className={cn("x-chat__in", drag && "dropping")}
      onDragOver={(e) => {
        if (!admin || ![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
      }}
      onDrop={(e) => {
        if (!admin) return;
        e.preventDefault();
        setDrag(false);
        void attach(e.dataTransfer.files?.[0]);
      }}
    >
      <div className="x-chat__h">
        <span className="x-ic" aria-hidden="true"><SparkIcon size={15} /></span>
        <h2>AI 助手</h2>
        {admin && (
          <>
            <button className={cn("x-chat__x x-chat__tool", list && "on")} onClick={() => void showList()} aria-label="历史对话" aria-pressed={!!list}>
              <HistoryIcon />
            </button>
            <button className="x-chat__x x-chat__tool" onClick={fresh} aria-label="新对话">
              <PlusIcon />
            </button>
          </>
        )}
        <button className="x-chat__x" onClick={onClose} aria-label="关闭 AI 助手">
          <CloseIcon />
        </button>
      </div>
      {list && (
        <div className="x-chatlog x-sessions">
          {list.map((row) => (
            <div key={row.id} className={cn("x-session", row.id === sessionId && "on")}>
              <button className="x-session__t" onClick={() => void open(row.id)}>
                <span className="truncate">{row.title || "新对话"}</span>
                <small>{when(row.updatedAt)}</small>
              </button>
              <button className="icon-btn" aria-label="删除对话" onClick={() => void remove(row)}><TrashIcon /></button>
            </div>
          ))}
          {!list.length && <div className="x-sessions__none">暂无对话</div>}
        </div>
      )}
      <div className="x-chatlog" ref={logRef} aria-live="polite" hidden={!!list}>
        {msgs.map((m) => (
          <div key={m.id} className={cn("x-msg", m.me ? "me" : "ai", m.cards?.length && "wide")}>
            {m.file && <span className="x-file"><PaperclipIcon size={13} />{m.file}</span>}
            {m.text}
            {m.cards?.map((c, i) => <CardView key={i} c={c} msgId={m.id} onOpenItem={onOpenItem} onAnswer={answer} onEffects={onEffects} toast={toast} />)}
          </div>
        ))}
        {busy && (
          <div className="x-msg ai">
            <span className="thinking"><i /><i /><i /></span>
          </div>
        )}
      </div>
      <div className="x-chips">
        {chips.map((c) => (
          <button key={c.label} onClick={() => setText(c.q)}>{c.label}</button>
        ))}
      </div>
      {att && (
        <div className="x-attach">
          <PaperclipIcon size={14} />
          <span className="truncate">{att.name}</span>
          <small>{att.fresh} 条新书签</small>
          <button type="button" className="icon-btn" aria-label="移除附件" onClick={() => setAtt(null)}><CloseIcon size={14} /></button>
        </div>
      )}
      <form className="x-comp" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        {admin && (
          <>
            <input ref={fileRef} type="file" accept=".html,.htm,text/html" hidden onChange={(e) => void attach(e.target.files?.[0])} aria-label="书签文件" />
            <button type="button" className={cn("btn x-clip", attBusy && "busy")} aria-label="附加书签文件" onClick={() => fileRef.current?.click()} disabled={attBusy}>
              <PaperclipIcon />
            </button>
          </>
        )}
        <textarea
          ref={taRef}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
          placeholder={admin ? "粘贴网址、SSH 命令，或者说要做什么…" : "搜索站点、收藏和监控…"}
          aria-label="给 AI 助手发消息"
        />
        <button className="btn pri" type="submit" aria-label="发送" disabled={busy}>
          <SendIcon />
        </button>
      </form>
    </div>
  );
}

type Toast = ReturnType<typeof useToast>;

function CardView({ c, msgId, onOpenItem, onAnswer, onEffects, toast }: { c: AgentCard; msgId: number; onOpenItem: Props["onOpenItem"]; onAnswer: (msgId: number, card: Extract<AgentCard, { type: "confirm" }>, approve: boolean, opts?: { ai?: boolean }) => Promise<void>; onEffects: Props["onEffects"]; toast: Toast }) {
  switch (c.type) {
    case "items":
      return (
        <div className="x-cites">
          {c.sites?.map((s) => <SiteRow key={s.id} s={s} />)}
          {c.contents?.map((x) => (
            <button key={x.id} className="res-row" onClick={() => onOpenItem("content", x.id)}><Tile src={x.icon} name={x.domain} size="sm" /><span className="truncate">{x.title}</span><small>{x.pinned ? "置顶 · " : ""}收藏</small></button>
          ))}
          {c.monitors?.map((x) => (
            <button key={x.id} className="res-row" onClick={() => onOpenItem("monitor", x.id)}><StatusDot status={x.status} /><span className="truncate">{x.name}</span><small>{x.kind === "server" ? "服务器" : "监控"}</small></button>
          ))}
          {!!c.more && <p className="x-more">还有 {c.more} 条</p>}
        </div>
      );
    case "install":
      return <Install m={c.monitor} toast={toast} />;
    case "confirm":
      return <Confirm c={c} msgId={msgId} onAnswer={onAnswer} />;
    case "download":
      return (
        <div className="x-acts">
          <a className="btn" href={c.href} download><DownloadIcon /> {c.label}</a>
        </div>
      );
    case "bookmarklet":
      return (
        <div className="x-acts">
          <BookmarkletLink />
        </div>
      );
    case "backups":
      return (
        <ul className="x-kv">
          {c.items.length ? c.items.map((b) => (
            <li key={b.key}><span>{new Date(b.at).toLocaleString("zh-CN", { hour12: false })}</span><b>{b.size > 1048576 ? `${(b.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b.size / 1024))} KB`}</b></li>
          )) : <li><span>还没有备份</span></li>}
        </ul>
      );
    case "settings":
      return (
        <ul className="x-kv">
          {c.rows.map((r) => <li key={r.label}><span>{r.label}</span><b>{r.value}</b></li>)}
        </ul>
      );
    case "categories":
      return (
        <div className="imp-cats x-catlist">
          {c.items.map((x) => <span key={x.kind + x.name} className="imp-cat">{x.name}<small>{x.kind === "site" ? "站点" : "收藏"} · {x.count}</small></span>)}
        </div>
      );
    case "summary":
      return <Summary c={c} onEffects={onEffects} toast={toast} />;
    case "import_job":
      return <ImportProgress c={c} onEffects={onEffects} />;
  }
  return null;
}

function SiteRow({ s }: { s: SiteDTO }) {
  return (
    <a className="res-row" href={s.url} target="_blank" rel="noopener noreferrer">
      <Tile src={s.icon} name={s.name} size="sm" />
      <span className="truncate">{s.name}</span>
      <small>{s.pinned ? "置顶 · " : ""}站点</small>
    </a>
  );
}

function Install({ m, toast }: { m: MonitorDTO; toast: Toast }) {
  const origin = typeof window !== "undefined" ? location.origin : "";
  if (!m.token) return null;
  const cmd = installCommand(origin, m.token);
  return (
    <>
      <pre className="code">{cmd}</pre>
      <div className="x-acts">
        <button className="btn" onClick={() => copyText(cmd).then(() => toast("已复制安装命令"))}>复制命令</button>
      </div>
    </>
  );
}

function Confirm({ c, msgId, onAnswer }: { c: Extract<AgentCard, { type: "confirm" }> & { state?: "done" | "cancelled" }; msgId: number; onAnswer: (msgId: number, card: Extract<AgentCard, { type: "confirm" }>, approve: boolean, opts?: { ai?: boolean }) => Promise<void> }) {
  const [busy, setBusy] = useState<"" | "yes" | "no">("");
  const [err, setErr] = useState("");
  const [ai, setAi] = useState(!!c.import?.aiAvailable);
  const go = async (approve: boolean) => {
    setBusy(approve ? "yes" : "no");
    setErr("");
    try {
      await onAnswer(msgId, c, approve, c.import ? { ai: ai && c.import.aiAvailable } : {});
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy("");
    }
  };
  const p = c.import;
  return (
    <div className={cn("x-confirm", c.danger && "danger", c.state && "answered")}>
      <b>{c.title}</b>
      {p && (
        <div className="imp compact">
          <div className="imp-stats">
            <span><b>{p.fresh}</b>新书签</span>
            <span><b>{p.duplicates}</b>已存在</span>
            <span><b>{p.sites}</b>站点</span>
            <span><b>{p.contents}</b>收藏</span>
          </div>
          {p.categories.length > 0 && (
            <div className="imp-cats">
              {p.categories.slice(0, 8).map((x) => <span key={x.kind + x.name} className={cn("imp-cat", !x.exists && "new")}>{x.name}<small>{x.kind === "site" ? "站点" : "收藏"} · {x.count}</small></span>)}
              {p.categories.length > 8 && <span className="imp-cat more">+{p.categories.length - 8}</span>}
            </div>
          )}
          {p.aiAvailable && !c.state && (
            <label className="imp-ai">
              <Switch checked={ai} onChange={setAi} label="用 AI 区分站点和收藏" />
              <span>AI 区分站点和收藏</span>
            </label>
          )}
        </div>
      )}
      {c.lines.length > 0 && (
        <ul>
          {c.lines.map((l, i) => <li key={i}>{l}</li>)}
          {!!c.more && <li className="x-more">还有 {c.more} 条</li>}
        </ul>
      )}
      {c.state ? (
        <p className="x-state">{c.state === "done" ? <><CheckIcon size={13} /> 已确认</> : "已取消"}</p>
      ) : (
        <div className="x-acts">
          <Button className="sm" onClick={() => void go(false)} loading={busy === "no"} disabled={!!busy}>取消</Button>
          <Button className={cn("sm", c.danger && "danger-solid")} variant={c.danger ? undefined : "primary"} onClick={() => void go(true)} loading={busy === "yes"} disabled={!!busy}>{c.confirmText}</Button>
        </div>
      )}
      {err && <p className="f-err" role="alert">{err}</p>}
    </div>
  );
}

function Summary({ c, onEffects, toast }: { c: Extract<AgentCard, { type: "summary" }>; onEffects: Props["onEffects"]; toast: Toast }) {
  const [busy, setBusy] = useState("");
  const [saved, setSaved] = useState("");
  const save = async (as: "site" | "content") => {
    setBusy(as);
    try {
      const r = await api<{ kind: "site"; site: SiteDTO; existing?: boolean } | { kind: "content"; content: ContentDTO; existing?: boolean }>("/api/add", { body: { url: c.url, as, dedupe: true } });
      onEffects([r.kind === "site" ? { type: "site", item: r.site } : { type: "content", item: r.content }]);
      setSaved(r.existing ? "已经收藏过" : as === "site" ? "已加入站点导航" : "已加入收藏内容");
    } catch (e) {
      toast(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="x-sum">
      <b>{c.title}</b>
      {c.summary && <p>{c.summary}</p>}
      {c.tags.length > 0 && <div className="tags">{c.tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>}
      {saved ? (
        <p className="x-state"><CheckIcon size={13} /> {saved}</p>
      ) : (
        <div className="x-acts">
          <Button className="sm" variant={c.kind === "site" ? "primary" : undefined} loading={busy === "site"} onClick={() => void save("site")}>存为站点</Button>
          <Button className="sm" variant={c.kind === "content" ? "primary" : undefined} loading={busy === "content"} onClick={() => void save("content")}>存为收藏</Button>
        </div>
      )}
    </div>
  );
}

function ImportProgress({ c, onEffects }: { c: Extract<AgentCard, { type: "import_job" }>; onEffects: Props["onEffects"] }) {
  const [job, setJob] = useState<ImportJob | null>(null);
  const fx = useRef(onEffects);
  fx.current = onEffects;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    let stop = false;
    const poll = async () => {
      try {
        const j = await api<ImportJob>(`/api/import/status?id=${c.jobId}`);
        if (stop) return;
        setJob(j);
        if (j.phase === "done") return fx.current([{ type: "reload", lists: ["category", "site", "content"] }]);
        if (j.phase === "error") return;
      } catch {
        return;
      }
      t = setTimeout(poll, 400);
    };
    t = setTimeout(poll, 200);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [c.jobId]);
  const pct = job ? (job.phase === "done" ? 100 : Math.round((job.done / Math.max(1, job.total)) * 100)) : 0;
  if (job?.phase === "done") return <p className="imp-done"><CheckIcon /> 已导入 {job.created.sites} 个站点、{job.created.contents} 条收藏{job.created.categories ? `，新建 ${job.created.categories} 个分类` : ""}</p>;
  if (job?.phase === "error") return <p className="f-err">{job.error ?? "导入失败"}</p>;
  return (
    <div className="imp-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="导入进度">
      <i style={{ width: `${pct}%` }} />
      <span>{job?.phase === "classify" ? "AI 分类" : "写入"} {pct}%</span>
    </div>
  );
}
