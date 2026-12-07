/* v0.6.0 站点/收藏 classifier test set — run: npx tsx tests/classify.test.ts
 * No network: layer 1 = URL rules, layer 2 = mocked page metadata (where given). AI layer not exercised. */
import { classifyByMeta, classifyByUrl, combine, type Kind, type MetaLike } from "../src/lib/classify";

const W = (title: string, siteName: string): MetaLike => ({ type: "website", title, siteName });
const A = (type = "article"): MetaLike => ({ type, title: "x", siteName: "y" });
const LD = (...t: string[]): MetaLike => ({ ldTypes: t, title: "x", siteName: "y" });

const CASES: [string, Kind, MetaLike?][] = [
  // —— sites
  ["https://github.com", "site"],
  ["https://www.google.com/", "site"],
  ["https://vercel.com/dashboard", "site"],
  ["https://console.aws.amazon.com/console/home", "site"],
  ["https://app.netlify.com/", "site"],
  ["https://app.slack.com/client", "site"],
  ["https://docs.python.org/3/", "site"],
  ["https://nextjs.org/docs", "site"],
  ["https://developer.mozilla.org/zh-CN/", "site"],
  ["https://react.dev/en/", "site"],
  ["https://www.figma.com/login", "site"],
  ["https://chat.openai.com/", "site"],
  ["https://chatgpt.com/", "site"],
  ["https://www.notion.so/product", "site"],
  ["https://claude.ai/new", "site", W("Claude", "Claude")],
  ["https://dash.cloudflare.com/login", "site"],
  ["https://www.bilibili.com/", "site"],
  ["https://www.zhihu.com/explore", "site"],
  ["https://excalidraw.com/", "site"],
  ["https://tailwindcss.com/docs", "site"],
  ["https://www.photopea.com/index.html", "site"],
  ["https://huggingface.co/spaces", "site"],
  ["https://www.v2ex.com/", "site"],
  ["https://news.ycombinator.com/", "site"],
  ["https://midjourney.com/app/", "site"],
  ["https://studio.youtube.com/", "site"],
  ["https://portal.azure.com/#home", "site"],
  ["https://www.canva.com/zh_cn/", "site"],
  ["https://regex101.com/", "site"],
  ["https://squoosh.app/", "site"],
  ["https://www.deepl.com/translator", "site", W("DeepL 翻译", "DeepL")],
  ["https://linear.app/features", "site"],
  ["https://gitea.tututool.tech/explore/repos", "site"],
  // —— content
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "content"],
  ["https://youtu.be/dQw4w9WgXcQ", "content"],
  ["https://www.bilibili.com/video/BV1GJ411x7h7", "content"],
  ["https://github.com/vercel/next.js", "content"],
  ["https://github.com/prisma/prisma/issues/12345", "content"],
  ["https://x.com/elonmusk/status/1234567890123", "content"],
  ["https://twitter.com/jack/status/20", "content"],
  ["https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster", "content"],
  ["https://www.zhihu.com/question/19550256", "content"],
  ["https://zhuanlan.zhihu.com/p/648731230", "content"],
  ["https://medium.com/@someone/how-i-built-a-bookmark-manager-8f3a2b1c", "content"],
  ["https://vercel.com/blog/nextjs-16", "content"],
  ["https://overreacted.io/a-complete-guide-to-useeffect/", "content"],
  ["https://www.ruanyifeng.com/blog/2024/05/weekly-issue-300.html", "content"],
  ["https://news.ycombinator.com/item?id=38000000", "content"],
  ["https://arxiv.org/abs/1706.03762", "content"],
  ["https://en.wikipedia.org/wiki/Bookmark_(digital)", "content"],
  ["https://juejin.cn/post/7300000000000000000", "content"],
  ["https://sspai.com/post/85000", "content"],
  ["https://www.v2ex.com/t/1000000", "content"],
  ["https://mp.weixin.qq.com/s/AbCdEfGh123456", "content", A()],
  ["https://www.theverge.com/2024/5/14/24156000/google-io-gemini", "content"],
  ["https://dev.to/someone/ten-tips-for-better-typescript-3kd9", "content"],
  ["https://www.reddit.com/r/selfhosted/comments/abc123/my_homelab_setup/", "content"],
  ["https://vimeo.com/76979871", "content"],
  ["https://www.xiaohongshu.com/explore/65a1b2c3d4e5f60708090a0b", "content"],
  ["https://blog.cloudflare.com/how-we-built-pingora", "content", A()],
  ["https://example.com/something", "content", LD("BlogPosting")],
  ["https://example.com/tools/json", "site", W("JSON 工具 - Example", "Example")],
];

const before = (u: URL): Kind => ((u.pathname === "/" || u.pathname === "") && !u.search && !u.hash ? "site" : "content");
const after = (u: URL, m?: MetaLike): Kind => {
  const r = classifyByUrl(u);
  const v = combine(r, classifyByMeta(m));
  return v?.kind ?? (r.conf >= 0.55 ? r.kind : "site");
};
let b = 0, a = 0, r0 = 0;
const miss: string[] = [];
for (const [url, want, meta] of CASES) {
  const u = new URL(url);
  if (before(u) === want) b++;
  if (after(u) === want) r0++;
  const got = after(u, meta);
  if (got === want) a++;
  else miss.push(`  ✗ ${url} → ${got} (want ${want}; ${classifyByUrl(u).why})`);
}
console.log(`cases: ${CASES.length}`);
console.log(`before (isBareDomain): ${b}/${CASES.length} = ${((100 * b) / CASES.length).toFixed(1)}%`);
console.log(`after  (rules only) : ${r0}/${CASES.length} = ${((100 * r0) / CASES.length).toFixed(1)}%`);
console.log(`after  (rules + meta): ${a}/${CASES.length} = ${((100 * a) / CASES.length).toFixed(1)}%`);
if (miss.length) console.log(miss.join("\n"));
process.exit(a / CASES.length >= 0.9 ? 0 : 1);
