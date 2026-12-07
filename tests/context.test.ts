/* v0.6.0 AI 助手 context budget — run: npx tsx tests/context.test.ts */
import assert from "node:assert/strict";
import { clipSummary, estTokens, historyBudget, msgTokens, planContext, type HistMsg } from "../src/lib/context";

assert.equal(estTokens(""), 0);
assert.equal(estTokens("你好世界"), 4);
assert.equal(estTokens("abcdefgh"), 2);
assert.equal(estTokens("添加 https://a.com"), 2 + Math.ceil(15 / 4));
assert.equal(historyBudget(32000, 3000), 32000 - 3000 - 9600);
assert.equal(historyBudget(4000, 5000), 0);

const mk = (n: number, size: number): HistMsg[] => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: "字".repeat(size) }));
// everything fits
let r = planContext(mk(6, 100), 10_000);
assert.equal(r.keep.length, 6);
assert.equal(r.overflow.length, 0);
// overflow: kept part fits the room, starts with a user turn, and is ≤ 60 % after folding
const msgs = mk(40, 500);
r = planContext(msgs, 5000);
const used = r.keep.reduce((a, m) => a + msgTokens(m), 0);
assert.ok(used <= 5000 * 0.6 + 600, `used ${used}`);
assert.equal(r.keep[0].role, "user");
assert.equal(r.overflow.length + r.keep.length, 40);
assert.equal(r.keep.at(-1)!.id, "m39");
// nothing fits: everything goes to the summary, nothing over budget is sent
r = planContext(mk(3, 20000), 1000);
assert.equal(r.keep.length, 0);
assert.equal(r.overflow.length, 3);
// summary truncation keeps the tail
const s = clipSummary("甲".repeat(500) + "乙".repeat(500), 300);
assert.ok(estTokens(s) <= 301 && s.endsWith("乙"));
console.log("context: all assertions passed");
