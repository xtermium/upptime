// node proxy/worker.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dispatch, JOBS, ttl, upstream } from "./worker.js";

// Cached until 90 s after the next 5-minute boundary.
assert.equal(ttl(Date.UTC(2026, 10, 8, 3, 0, 0)), 390);
assert.equal(ttl(Date.UTC(2026, 10, 8, 3, 4, 59)), 91);
assert.equal(ttl(Date.UTC(2026, 10, 8, 3, 2, 30)), 240);

// Only the page's own reads pass.
assert.equal(upstream("/repos/xtermium/upptime/issues", "?state=open&labels=status"), "https://api.github.com/repos/xtermium/upptime/issues?state=open&labels=status");
assert.equal(upstream("/repos/xtermium/upptime/issues/3/comments", ""), "https://api.github.com/repos/xtermium/upptime/issues/3/comments");
assert.equal(upstream("/repos/xtermium/upptime/commits", "?path=history%2Fsync-server.yml"), "https://api.github.com/repos/xtermium/upptime/commits?path=history%2Fsync-server.yml");
assert.equal(upstream("/xtermium/upptime/master/history/summary.json", ""), "https://raw.githubusercontent.com/xtermium/upptime/master/history/summary.json");
assert.equal(upstream("/xtermium/upptime/master/graphs/sync-server/response-time-week.png", ""), "https://raw.githubusercontent.com/xtermium/upptime/master/graphs/sync-server/response-time-week.png");
assert.equal(upstream("/xtermium/upptime/master/fonts/jetbrains-mono-latin.woff2", ""), "https://raw.githubusercontent.com/xtermium/upptime/master/fonts/jetbrains-mono-latin.woff2");
for (const p of ["/xtermium/upptime/master/fonts/x.ttf", "/xtermium/upptime/master/fonts/a/b.woff2", "/user", "/repos/xtermium/xtermium-api/issues", "/repos/xtermium/upptime/contents/x", "/xtermium/upptime/master/.upptimerc.yml", "/xtermium/upptime/master/history/../../x", "/xtermium/xtermium-api/main/history/a.yml", "/xtermium/upptime/main/history/summary.json", "/xtermium/upptime/master/api/sync-server/uptime.json"])
  assert.equal(upstream(p, ""), null, p);
// Each cron starts its workflow with the Worker's own token, and fails loudly when it can't.
const calls = [];
const github = (status) => async (url, init) => (calls.push({ url, init }), { status, ok: status >= 200 && status < 300 });
const env = { DISPATCH_TOKEN: "t" };
await dispatch("*/5 * * * *", env, github(204));
assert.equal(calls[0].url, "https://api.github.com/repos/xtermium/upptime/actions/workflows/uptime.yml/dispatches");
assert.equal(calls[0].init.method, "POST");
assert.equal(calls[0].init.headers.authorization, "Bearer t");
assert.deepEqual(JSON.parse(calls[0].init.body), { ref: "main" });
await dispatch("20 * * * *", env, github(204));
assert.equal(calls[1].url, "https://api.github.com/repos/xtermium/scoop/actions/workflows/excavator.yml/dispatches");
await dispatch("30 1 * * *", env, github(200));
assert.equal(calls[2].url, "https://api.github.com/repos/xtermium/xtermium/actions/workflows/nightly.yml/dispatches");
assert.deepEqual(JSON.parse(calls[2].init.body), { ref: "main", inputs: { scheduled: "true" } });
await assert.rejects(dispatch("*/5 * * * *", env, github(403)), /403/);
await assert.rejects(dispatch("*/5 * * * *", { GITHUB_TOKEN: "read-only" }, github(204)), /DISPATCH_TOKEN/);
await assert.rejects(dispatch("0 0 * * *", env, github(204)), /No job/);
// Every cron the Worker is deployed with has a job, and the other way round.
const crons = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "")).triggers.crons;
assert.deepEqual([...crons].sort(), Object.keys(JOBS).sort());
console.log("ok");
