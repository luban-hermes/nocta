import type { CategoryDTO, ContentDTO, MonitorDTO, SiteDTO } from "./types";

/* AI 助手 (v0.5.0): what /api/assistant answers with — text, compact result cards, and state changes the page applies locally */

export interface ImportPreviewDTO {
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

export type AgentCard =
  | { type: "items"; sites?: SiteDTO[]; contents?: ContentDTO[]; monitors?: MonitorDTO[]; more?: number }
  | { type: "install"; monitor: MonitorDTO }
  | { type: "confirm"; id: string; action: string; title: string; lines: string[]; more?: number; danger?: boolean; confirmText: string; import?: ImportPreviewDTO; state?: "done" | "cancelled" }
  | { type: "download"; href: string; label: string }
  | { type: "bookmarklet" }
  | { type: "backups"; items: { key: string; size: number; at: string }[]; last?: { at: string; ok: boolean; error?: string } | null }
  | { type: "settings"; rows: { label: string; value: string }[] }
  | { type: "categories"; items: { name: string; kind: "site" | "content"; count: number }[] }
  | { type: "summary"; url: string; title: string; summary: string; kind: "site" | "content"; tags: string[] }
  | { type: "import_job"; jobId: string; total: number };

export type AgentEffect =
  | { type: "site"; item: SiteDTO }
  | { type: "content"; item: ContentDTO }
  | { type: "monitor"; item: MonitorDTO }
  | { type: "remove"; kind: "site" | "content" | "monitor"; ids: string[] }
  | { type: "categories"; items: CategoryDTO[] }
  | { type: "reload"; lists: ("site" | "content" | "category")[] }
  | { type: "flags"; siteFailover?: boolean; publicMonitors?: boolean };

export interface AgentReply {
  reply: string;
  cards: AgentCard[];
  effects: AgentEffect[];
  /** how the answer was produced: function calling, JSON mode (provider without tools), or the built-in rules */
  mode: "tools" | "json" | "rules";
  /** v0.6.0: admin conversations are stored on the server */
  sessionId?: string;
  title?: string;
  msgId?: string;
}
