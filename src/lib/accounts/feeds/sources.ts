/**
 * Data feed sources for table columns and rows. A source fills a column by
 * looking each row's key up (`column`), and may also produce rows (`rows`).
 * Hosts are fixed here; keys and config only ever fill path or query parts.
 * No app imports, so node can test this file on its own.
 */
export type Ctx = { fetch: typeof fetch; secret: string | null; config: Record<string, string> };
export type FeedIssue = { n: number; title: string; url: string; closed: boolean };
export type Source = {
  label: string;
  /** What the key column has to hold, shown when setting the feed up. */
  keyHint: string;
  fields: Record<string, string>;
  /** The column type of each field; text when left out. */
  types?: Record<string, { type: "number" | "currency" | "select"; options?: string[] }>;
  secret?: { label: string; pattern: RegExp };
  /** A normalized lookup key, or null when the cell isn't one (nothing is fetched). */
  key(raw: string, config: Record<string, string>): string | null;
  column(key: string, ctx: Ctx): Promise<Record<string, string>>;
  rows?(since: string | null, ctx: Ctx): Promise<FeedIssue[]>;
};

export const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

async function json(ctx: Ctx, url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await ctx.fetch(url, { headers: { "User-Agent": "corkboard", ...headers }, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

const money = (n: unknown) => {
  const v = Number(n);
  if (!Number.isFinite(v)) throw new Error("No price in the answer");
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 6 : 2 });
};
const percent = (n: number) => (Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${n.toFixed(2)}%` : "");

const prices: Source = {
  label: "Prices",
  keyHint: "a ticker such as BTC, ETH-USD or AAPL",
  fields: { price: "Price (USD)", change: "Change today" },
  types: { price: { type: "currency" }, change: { type: "number" } },
  key(raw, config) {
    const s = raw.trim().replace(/^\$/, "").toUpperCase();
    if (config.market === "stock") return /^[A-Z]{1,6}(?:[.-][A-Z]{1,2})?$/.test(s) ? s : null;
    return /^[A-Z0-9]{2,10}(?:-USD)?$/.test(s) ? (s.endsWith("-USD") ? s : `${s}-USD`) : null;
  },
  async column(key, ctx) {
    if (ctx.config.market === "stock") {
      // Yahoo's chart endpoint needs no key but isn't a documented API.
      const m = (await json(ctx, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(key)}?range=1d&interval=1d`)).chart?.result?.[0]?.meta;
      return { price: money(m?.regularMarketPrice), change: percent(Number(m?.regularMarketChangePercent)) };
    }
    // Coinbase Exchange public stats: rolling 24 hours, no key.
    const s = await json(ctx, `https://api.exchange.coinbase.com/products/${encodeURIComponent(key)}/stats`);
    return { price: money(s.last), change: percent(((Number(s.last) - Number(s.open)) / Number(s.open)) * 100) };
  },
};

const signalor: Source = {
  label: "Signalor",
  keyHint: "a Signalor brand ID",
  fields: { mentions: "Mentions (30 days)", score: "Sentiment (-100 to 100)", negative: "Negative mentions (30 days)" },
  types: { mentions: { type: "number" }, score: { type: "number" }, negative: { type: "number" } },
  secret: { label: "Signalor key with Brand snapshot read", pattern: /^sgsa_[a-f0-9]{64}$/ },
  key: (raw) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.trim()) ? raw.trim().toLowerCase() : null),
  async column(key, ctx) {
    if (!ctx.secret) throw new Error("Add a Signalor key to this feed");
    // Whole hours, so repeat reads hit Signalor's report cache.
    const end = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const q = new URLSearchParams({ startDate: new Date(end.getTime() - 30 * 86_400_000).toISOString(), endDate: end.toISOString() });
    const body = await json(ctx, `https://api.signalor.app/api/brands/${key}/intelligence-snapshot?${q}`, { Authorization: `Bearer ${ctx.secret}` });
    const s = (body.data ?? body).sentiment?.current;
    if (!s || typeof s.total !== "number") throw new Error("Signalor's answer had no sentiment totals");
    return { mentions: String(s.total), score: String(Math.round(Number(s.averageScore) * 100)), negative: String(s.negative) };
  },
};

const ghHeaders = (ctx: Ctx) => {
  if (!ctx.secret) throw new Error("Connect GitHub on the Account page");
  return { Authorization: `Bearer ${ctx.secret}`, Accept: "application/vnd.github+json" };
};

const github: Source = {
  label: "GitHub",
  keyHint: "owner/repo, owner/repo#12 or an issue link",
  fields: { state: "State", title: "Title", open: "Open issues and PRs", stars: "Stars" },
  types: { state: { type: "select", options: ["open", "closed"] }, open: { type: "number" }, stars: { type: "number" } },
  key(raw, config) {
    const s = raw.trim();
    const link = /github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/i.exec(s);
    const [repo, n] = link ? [link[1], link[2]] : /^#\d+/.test(s) && config.repo ? [config.repo, /^#(\d+)/.exec(s)![1]] : s.split("#");
    if (!REPO.test(repo) || (n !== undefined && !/^\d{1,9}$/.test(n))) return null;
    return n === undefined ? repo : `${repo}#${n}`;
  },
  async column(key, ctx): Promise<Record<string, string>> {
    const [repo, n] = key.split("#");
    if (n) {
      const i = await json(ctx, `https://api.github.com/repos/${repo}/issues/${n}`, ghHeaders(ctx));
      return { state: String(i.state), title: String(i.title) };
    }
    const r = await json(ctx, `https://api.github.com/repos/${repo}`, ghHeaders(ctx));
    return { open: String(r.open_issues_count), stars: String(r.stargazers_count) };
  },
  /** First run: every open issue. After that: only what changed since, open or closed. */
  async rows(since, ctx) {
    const repo = ctx.config.repo;
    if (!REPO.test(repo ?? "")) throw new Error("Enter the repository as owner/repo");
    const out: FeedIssue[] = [];
    for (let page = 1; page <= 20; page++) {
      const q = new URLSearchParams({ per_page: "100", page: String(page), sort: "created", direction: "asc", state: since ? "all" : "open" });
      if (since) q.set("since", since);
      const list = (await json(ctx, `https://api.github.com/repos/${repo}/issues?${q}`, ghHeaders(ctx))) as
        { number: number; title: string; html_url: string; state: string; pull_request?: unknown }[];
      // The issues endpoint returns pull requests too.
      for (const i of list) if (!i.pull_request) out.push({ n: i.number, title: i.title, url: i.html_url, closed: i.state === "closed" });
      if (list.length < 100) return out;
    }
    throw new Error("More than 2,000 issues and PRs; this repository is too large for the feed");
  },
};

export const SOURCES: Record<string, Source> = { github, prices, signalor };
