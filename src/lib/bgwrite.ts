import "server-only";

/*
 * Background writes (v0.5.0). The icon and cover backfills can touch thousands of rows after a start-up or an
 * import. SQLite has one writer at a time, and a request that reads and then writes inside a transaction (a drag
 * reorder, an edit) waits for the lock — with several background workers writing in parallel it could wait for
 * the whole busy timeout (seen: a reorder took 10 s at 5000 bookmarks right after start-up). So background jobs
 * write one statement at a time through this queue and leave a short gap after each, which keeps the lock free
 * for requests almost all the time. A write that still meets a locked database is retried a few times.
 */
let chain: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const locked = (e: unknown) => /database is locked|SQLITE_BUSY/i.test(String((e as Error)?.message ?? e));

export function bgWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    try {
      for (let i = 0; ; i++) {
        try {
          return await fn();
        } catch (e) {
          if (!locked(e) || i >= 5) throw e;
          await sleep(200 * (i + 1));
        }
      }
    } finally {
      await sleep(15);
    }
  });
  chain = run.catch(() => {});
  return run;
}
