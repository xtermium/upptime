// status-api.xtermium.com: the status page's GitHub reads, cached at Cloudflare, so visitors never
// spend GitHub's 60-calls-an-hour-per-IP allowance. .upptimerc.yml points `apiBaseUrl` and
// `userContentBaseUrl` here. Only the reads the page makes pass; anything else is a 404, so this
// is no open proxy for our token.
//
// Upptime commits new results every 5 minutes (the run takes about a minute), so a cached answer
// lives until shortly after the next run should have landed, then is fetched fresh.
//
// The Worker is also the organisation's timer: GitHub drops nearly all of its scheduled workflow
// events (1 to 5 Uptime runs a day against 288 asked for, an hourly job 1 to 3 times a day, measured
// 2026-12-05), so each cron trigger here (wrangler.jsonc) starts one workflow by workflow_dispatch
// (JOBS below). The workflows keep their own `schedule` as the fallback.

const REPO = "xtermium/upptime";
const PAGE = "https://status.xtermium.com";
const API = [
  new RegExp(`^/repos/${REPO}/issues$`),
  new RegExp(`^/repos/${REPO}/issues/\\d+$`),
  new RegExp(`^/repos/${REPO}/issues/\\d+/comments$`),
  new RegExp(`^/repos/${REPO}/commits$`),
];
const RAW = new RegExp(`^/${REPO}/master/(history|graphs)/[\\w./-]+$`); // the page asks for master/ only
const FONT = new RegExp(`^/${REPO}/master/fonts/[\\w-]+\\.woff2$`); // the page's own fonts (.upptimerc.yml css)

/** Seconds until 90 s after the next 5-minute boundary: when the next check's commit is in. */
export function ttl(nowMs) {
  const s = Math.floor(nowMs / 1000);
  return 300 - (s % 300) + 90;
}

/** Where a path goes upstream, or null when the page never asks for it. */
export function upstream(path, search) {
  if (API.some((r) => r.test(path))) return `https://api.github.com${path}${search}`;
  if ((RAW.test(path) || FONT.test(path)) && !path.includes("..")) return `https://raw.githubusercontent.com${path}`;
  return null;
}

const NIGHTLY = { repo: "xtermium/xtermium", workflow: "nightly.yml", inputs: { scheduled: "true" } };

/**
 * The workflow each cron in wrangler.jsonc starts, on `main`. Keep the two lists in step: a cron
 * without a job here fails its run. The nightly's `scheduled` input makes it skip the build when
 * main has not moved, as its own schedule does (a run by hand always builds).
 */
export const JOBS = {
  "*/5 * * * *": { repo: REPO, workflow: "uptime.yml" },
  "20 * * * *": { repo: "xtermium/scoop", workflow: "excavator.yml" },
  "30 1 * * *": NIGHTLY,
  // Twice more: GitHub often has no Mac free, and one two hours later. A run ends in seconds when the
  // night's build is out for every system.
  "30 3 * * *": NIGHTLY,
  "30 5 * * *": NIGHTLY,
};

/** Starts the workflow of one cron. Throws when GitHub refuses, so the failure shows in the Worker's cron events. */
export async function dispatch(cron, env, fetcher = fetch) {
  const job = JOBS[cron];
  if (!job) throw new Error(`No job for the cron "${cron}"`);
  if (!env.DISPATCH_TOKEN) throw new Error(`DISPATCH_TOKEN is unset: ${job.workflow} not started`);
  const res = await fetcher(`https://api.github.com/repos/${job.repo}/actions/workflows/${job.workflow}/dispatches`, {
    method: "POST",
    headers: { "user-agent": "xtermium-status-proxy", accept: "application/vnd.github+json", authorization: `Bearer ${env.DISPATCH_TOKEN}` },
    body: JSON.stringify({ ref: "main", ...(job.inputs && { inputs: job.inputs }) }),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to starting ${job.repo} ${job.workflow}`);
}

const cors = { "access-control-allow-origin": PAGE, "access-control-allow-headers": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-max-age": "86400", vary: "origin" };

export default {
  async scheduled(event, env) {
    await dispatch(event.cron, env);
  },
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });
    const url = new URL(req.url);
    const target = upstream(url.pathname, url.search);
    if (!target) return new Response("Not found", { status: 404, headers: cors });

    const key = new Request(target);
    const cache = caches.default;
    const hit = await cache.match(key);
    if (hit) return hit;

    const headers = { "user-agent": "xtermium-status-proxy", accept: req.headers.get("accept") || "*/*" };
    if (env.GITHUB_TOKEN && target.startsWith("https://api.github.com")) headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
    const up = await fetch(target, { headers });

    const age = ttl(Date.now());
    const res = new Response(up.body, up);
    for (const h of ["set-cookie", "x-github-request-id", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-used", "x-ratelimit-resource"]) res.headers.delete(h);
    const link = up.headers.get("link"); // pagination stays on the proxy
    if (link) res.headers.set("link", link.replaceAll("https://api.github.com", url.origin));
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    // The browser may keep it a minute; Cloudflare keeps it until the next check's results are in.
    // Fonts never change with a check: a day everywhere, typed as fonts (raw GitHub serves them as octet-stream).
    const font = FONT.test(url.pathname);
    if (font && up.ok) res.headers.set("content-type", "font/woff2");
    res.headers.set("cache-control", !up.ok ? "no-store" : font ? "public, max-age=86400" : `public, max-age=60, s-maxage=${age}`);
    if (up.ok) ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  },
};
