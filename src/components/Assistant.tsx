"use client";
import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import type { AgentEffect } from "@/lib/agent-types";
import { cn } from "@/lib/utils";
import { SparkIcon } from "./Icons";
import type { ChatMsg } from "./AssistantPanel";

export const GREET_ADMIN = "粘贴网址、SSH 或 API，或者直接告诉我要做什么";

/*
 * AI 助手 shell (v0.5.0): the floating button and the sliding panel. The panel itself (agent cards, confirm cards,
 * import, …) is a separate chunk loaded the first time the pointer approaches the button, so the home page's
 * own JavaScript does not grow. The conversation lives here, so closing the panel keeps it.
 */
const load = () => import("./AssistantPanel");
const Panel = dynamic(() => load().then((m) => m.AssistantPanel), { ssr: false, loading: () => <div className="x-chatlog" /> });

export function Assistant({ open, setOpen, admin, aiEnabled, onEffects, onOpenItem }: { open: boolean; setOpen: (v: boolean) => void; admin: boolean; aiEnabled: boolean; onEffects: (e: AgentEffect[]) => void; onOpenItem: (type: "content" | "monitor", id: string) => void }) {
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => [{ id: 0, me: false, text: admin ? GREET_ADMIN : "搜索站点、收藏和监控" }]);
  // v0.6.0: the admin's conversation is stored on the server; undefined = not restored yet, null = a new chat
  const [sessionId, setSessionId] = useState<string | null | undefined>(admin ? undefined : null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, setOpen]);
  return (
    <>
      <button className={cn("x-fab", open && "off")} onClick={() => setOpen(true)} onPointerEnter={() => void load()} onFocus={() => void load()} onTouchStart={() => void load()} aria-label="打开 AI 助手" aria-expanded={open}>
        <SparkIcon size={24} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.aside
            className="x-chat"
            role="dialog"
            aria-label="AI 助手"
            initial={{ x: "calc(-100% - 24px)" }}
            animate={{ x: 0 }}
            exit={{ x: "calc(-100% - 24px)" }}
            transition={{ type: "tween", duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          >
            <Panel msgs={msgs} setMsgs={setMsgs} sessionId={sessionId} setSessionId={setSessionId} admin={admin} aiEnabled={aiEnabled} onClose={() => setOpen(false)} onEffects={onEffects} onOpenItem={onOpenItem} />
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
