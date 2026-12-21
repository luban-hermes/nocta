/* v0.6.3 data: 图标单测 — run: npx tsx --conditions=react-server tests/dataicon.test.ts */
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.NOCTA_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "nocta-dataicon-"));

let fail = 0, n = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  n++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fail++; console.log(`✗ ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
  else console.log(`✓ ${name}`);
};

// the LAN app "ChatGPT2API" head: one inline percent-encoded SVG (fill=currentColor, width/height 1em), no /favicon.ico
export const CHATGPT2API_SVG =
  '<svg fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>OpenAI</title><path d="M12 2a5 5 0 0 1 4.9 4 5 5 0 0 1 3.1 8 5 5 0 0 1-4.9 6 5 5 0 0 1-7.1 0A5 5 0 0 1 3.1 14a5 5 0 0 1 3.1-8A5 5 0 0 1 12 2zm0 4.5L8 9v6l4 2.5 4-2.5V9z"></path></svg>';
export const CHATGPT2API_HREF = "data:image/svg+xml," + encodeURIComponent(CHATGPT2API_SVG);
export const CHATGPT2API_HEAD = `<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT2API</title><link rel="icon" href="${CHATGPT2API_HREF}"></head><body><div id="root"></div></body></html>`;

async function main() {
  const { decodeDataIcon, monoSvg, sniff } = await import("../src/lib/icons");
  const { parseHtml } = await import("../src/lib/metadata");

  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  PNG.writeUInt32BE(48, 16);
  PNG.writeUInt32BE(48, 20);

  // —— base64
  let r = decodeDataIcon("data:image/png;base64," + PNG.toString("base64"));
  eq("base64 png", r.img && [r.img.info.ext, r.img.info.w], ["png", 48]);
  r = decodeDataIcon("data:image/png;base64," + PNG.toString("base64").replace(/(.{10})/g, "$1\n"));
  eq("base64 with line breaks", r.img?.info.ext, "png");
  r = decodeDataIcon("data:image/svg+xml;charset=utf-8;base64," + Buffer.from(CHATGPT2API_SVG).toString("base64"));
  eq("base64 svg with charset param", r.img?.info.ext, "svg");
  r = decodeDataIcon("DATA:Image/PNG;BASE64," + PNG.toString("base64"));
  eq("case-insensitive scheme/mime", r.img?.info.ext, "png");
  r = decodeDataIcon("data:image/x-icon;base64," + (() => { const b = Buffer.alloc(62); b.writeUInt16LE(1, 2); b.writeUInt16LE(1, 4); b[6] = 32; return b.toString("base64"); })());
  eq("base64 ico", r.img && [r.img.info.ext, r.img.info.w], ["ico", 32]);
  eq("bad base64", decodeDataIcon("data:image/png;base64,@@@notbase64@@@").reason, "data: 地址的 base64 无效");

  // —— percent-encoded
  r = decodeDataIcon(CHATGPT2API_HREF);
  eq("exact example decodes", r.img?.info.ext, "svg");
  eq("em width → svg width 512", r.img?.info.w, 512);
  eq("decoded bytes = original svg", r.img?.buf.toString("utf8"), CHATGPT2API_SVG);
  r = decodeDataIcon("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='7' fill='%23e33'/></svg>");
  eq("raw utf8 svg with %23 colour", r.img?.buf.toString().includes("fill='#e33'"), true);
  r = decodeDataIcon("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><text>100%</text><rect width='9' height='9'/></svg>");
  eq("stray % kept", r.img?.buf.toString().includes("100%<"), true);

  // —— rejected
  eq("text/html mime", decodeDataIcon("data:text/html,<svg></svg>").reason?.startsWith("不支持的图片类型"), true);
  eq("no mime", decodeDataIcon("data:,hello").reason?.startsWith("不支持的图片类型"), true);
  eq("image/svg mime but html body", decodeDataIcon("data:image/svg+xml,<html><body>hi there, not an svg</body></html>").reason, "返回的不是图片");
  eq("png mime but garbage", decodeDataIcon("data:image/png;base64," + Buffer.alloc(40, 7).toString("base64")).reason, "返回的不是图片");
  eq("missing comma", decodeDataIcon("data:image/png;base64").reason, "data: 地址格式无效");
  const big = Buffer.concat([Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'>"), Buffer.alloc(1024 * 1024, 0x20), Buffer.from("</svg>")]);
  eq("oversize base64", decodeDataIcon("data:image/svg+xml;base64," + big.toString("base64")).reason, "图片超过 1 MB");
  eq("oversize percent", decodeDataIcon("data:image/svg+xml," + encodeURIComponent(big.toString())).reason, "图片超过 1 MB");

  // —— sniff of em-sized svg directly
  eq("sniff em svg", sniff(Buffer.from(CHATGPT2API_SVG))?.w, 512);

  // —— monochrome detection
  eq("example is mono", monoSvg(Buffer.from(CHATGPT2API_SVG)).mono, true);
  eq("stroke currentColor mono", monoSvg(Buffer.from('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M1 1h9"/></svg>')).mono, true);
  eq("no currentColor → untouched", monoSvg(Buffer.from('<svg viewBox="0 0 1 1"><path fill="#000" d="M0 0h1"/></svg>')).mono, false);
  eq("no fill at all → untouched", monoSvg(Buffer.from('<svg viewBox="0 0 1 1"><path d="M0 0h1"/></svg>')).mono, false);
  const mixed = monoSvg(Buffer.from('<svg viewBox="0 0 2 1"><path fill="currentColor" d="M0 0h1"/><path style="fill:#e33" d="M1 0h1"/></svg>'));
  eq("mixed colours → not mono", mixed.mono, false);
  eq("mixed colours → currentColor neutralised", mixed.buf.toString().includes("#8b95a7") && !/currentcolor/i.test(mixed.buf.toString()), true);

  // —— metadata keeps data: hrefs, scores svg 400, favicon field stays a URL
  const meta = parseHtml(CHATGPT2API_HEAD, "http://192.168.1.20:5005/");
  eq("parseHtml keeps data icon", meta.icons?.length === 1 && meta.icons[0].url === CHATGPT2API_HREF, true);
  eq("data svg scored 400", meta.icons?.[0].score, 400);
  eq("favicon field not a data uri", meta.favicon, "http://192.168.1.20:5005/favicon.ico");
  const meta2 = parseHtml(`<head><link rel="icon" href="data:text/html,<b>x</b>"><link rel="icon" href="data:image/png;base64,${PNG.toString("base64")}" sizes="48x48"><link rel="icon" href="/f.ico"></head>`, "https://a.example/");
  eq("non-image data dropped, png data kept", meta2.icons?.map((i) => [i.url.slice(0, 15), i.score]), [["data:image/png;", 48], ["https://a.examp", 16]]);
  eq("favicon field = first real url", meta2.favicon, "https://a.example/f.ico");

  console.log(`\n${n - fail}/${n} passed`);
  process.exit(fail ? 1 : 0);
}
main();
