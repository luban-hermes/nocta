"use client";
import { useRef, useState } from "react";
import { api } from "@/lib/client";
import { Button } from "./ui/button";
import { Field, Input, Select, Textarea } from "./ui/input";
import { useToast } from "./ui/toast";

/* v0.6.2 (item 30): 「SSH 登录」 server monitors — mode, auth method, credentials, 「测试」.
 * Secrets are write-only: the client is told only whether one is saved; empty fields keep the saved value. */

export type SshForm = { mode: "ssh" | "agent"; sshAuth: "password" | "key"; sshPassword: string; sshKey: string; sshPassphrase: string };
export const emptySsh = (mode: "ssh" | "agent" = "ssh", sshAuth: "password" | "key" = "password"): SshForm => ({ mode, sshAuth, sshPassword: "", sshKey: "", sshPassphrase: "" });

/** the request fields for a create / PATCH: empty secrets are left out (= keep) */
export function sshBody(v: SshForm) {
  return {
    mode: v.mode,
    ...(v.mode === "ssh"
      ? { sshAuth: v.sshAuth, ...(v.sshPassword ? { sshPassword: v.sshPassword } : {}), ...(v.sshKey.trim() ? { sshKey: v.sshKey } : {}), ...(v.sshPassphrase ? { sshPassphrase: v.sshPassphrase } : {}) }
      : {}),
  };
}

const MODES = [
  { value: "ssh", label: "SSH 登录" },
  { value: "agent", label: "探针推送" },
];
const AUTHS = [
  { value: "password", label: "密码" },
  { value: "key", label: "私钥" },
];

export function SshFields({
  v,
  set,
  saved,
  target,
}: {
  v: SshForm;
  set: (v: SshForm) => void;
  /** what is already stored (edit form) */
  saved?: { password: boolean; key: boolean; passphrase: boolean };
  /** what to test: { id } of a saved monitor and/or { ssh } / { host, port, user } from the form */
  target: () => Record<string, unknown> | null;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const test = async () => {
    const t = target();
    if (!t) return;
    setBusy(true);
    try {
      const r = await api<{ ok: boolean; error?: string; ms?: number; hostname?: string }>("/api/monitors/ssh-test", { body: { ...t, ...sshBody(v) } });
      if (r.ok) toast(`连接成功${r.hostname ? ` · ${r.hostname}` : ""} · ${r.ms} ms`);
      else toast(r.error || "连接失败", "error");
    } catch (e) {
      toast(e instanceof Error ? e.message : "连接失败", "error");
    } finally {
      setBusy(false);
    }
  };
  const keep = "已保存，留空不变";
  return (
    <>
      <div className="f-2">
        <Field label="方式"><Select ariaLabel="方式" value={v.mode} onChange={(m) => set({ ...v, mode: m === "agent" ? "agent" : "ssh" })} options={MODES} /></Field>
        {v.mode === "ssh" && <Field label="认证"><Select ariaLabel="认证" value={v.sshAuth} onChange={(a) => set({ ...v, sshAuth: a === "key" ? "key" : "password" })} options={AUTHS} /></Field>}
      </div>
      {v.mode === "ssh" &&
        (v.sshAuth === "password" ? (
          <Field label="密码"><Input type="password" autoComplete="new-password" value={v.sshPassword} placeholder={saved?.password ? keep : ""} onChange={(e) => set({ ...v, sshPassword: e.target.value })} aria-label="SSH 密码" /></Field>
        ) : (
          <>
            <Field label="私钥">
              <Textarea className="ssh-key" rows={4} spellCheck={false} autoComplete="off" value={v.sshKey} placeholder={saved?.key ? keep : "-----BEGIN OPENSSH PRIVATE KEY-----"} onChange={(e) => set({ ...v, sshKey: e.target.value })} aria-label="SSH 私钥" />
            </Field>
            <div className="f-2">
              <Field label="口令（可选）"><Input type="password" autoComplete="new-password" value={v.sshPassphrase} placeholder={saved?.passphrase ? keep : ""} onChange={(e) => set({ ...v, sshPassphrase: e.target.value })} aria-label="私钥口令" /></Field>
              <Field label="文件">
                <Button type="button" onClick={() => file.current?.click()}>选择私钥文件</Button>
              </Field>
            </div>
            <input
              ref={file}
              type="file"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                if (f.size > 16384) return toast("文件太大，不像私钥", "error");
                set({ ...v, sshKey: await f.text() });
              }}
            />
          </>
        ))}
      {v.mode === "ssh" && (
        <Button type="button" loading={busy} onClick={test}>测试连接</Button>
      )}
    </>
  );
}
