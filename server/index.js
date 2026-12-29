// mbridge server: an API for degoog and a small web page for you.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Browser } from "./cdp.js";
import { NeedsYou, Sites } from "./sites.js";
import { Viewer } from "./viewer.js";

const env = process.env;
const PORT = Number(env.MBRIDGE_PORT || 4488);
const PASSWORD = env.MBRIDGE_PASSWORD ?? "";
const WIDTH = 1280;
const HEIGHT = 800;
const MAX_REQUEST = 64 * 1024;
const LOGIN_DELAY_MS = 1000;
const HOSTS = (env.MBRIDGE_SITES ||
  "www.google.com,www.bing.com,duckduckgo.com,html.duckduckgo.com,lite.duckduckgo.com,www.startpage.com,search.brave.com,www.ecosia.org")
  .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

if (PASSWORD.length < 12) {
  console.error("Set MBRIDGE_PASSWORD to at least 12 characters.");
  process.exit(1);
}

const browser = await Browser.launch({
  binary: env.CHROMIUM || "chromium",
  dataDir: env.MBRIDGE_DATA || "/config",
  memoryDir: env.MBRIDGE_MEMORY || "/dev/shm/mbridge",
  width: WIDTH,
  height: HEIGHT,
  extraArgs: (env.CHROMIUM_ARGS || "").split(/\s+/).filter(Boolean),
  onExit: (code) => {
    console.error(`Chromium stopped (code ${code}).`);
    process.exit(1); // Docker starts everything again
  },
});
// example.com is what degoog's "test transport" button loads, so it always works.
const sites = new Sites(browser, [...HOSTS, "example.com"]);
const viewer = new Viewer(WIDTH, HEIGHT);

const digest = (text) => createHash("sha256").update(text).digest();
const passwordOk = (given) => timingSafeEqual(digest(String(given ?? "")), digest(PASSWORD));
const session = randomBytes(32).toString("hex"); // a restart signs everyone out
const signedIn = (req) => (req.headers.cookie ?? "").split(/;\s*/).includes(`mbridge=${session}`);

const send = (res, code, body, headers = {}) => {
  const json = !(typeof body === "string" || Buffer.isBuffer(body));
  res.writeHead(code, { "cache-control": "no-store", ...(json ? { "content-type": "application/json" } : {}), ...headers });
  res.end(json ? JSON.stringify(body) : body);
};
const readJson = async (req) => {
  if (!/^application\/json/.test(req.headers["content-type"] ?? "")) throw new Error("send JSON");
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_REQUEST) throw new Error("the request was too big");
  }
  return JSON.parse(text);
};
const page = (name) => readFileSync(new URL(`./web/${name}`, import.meta.url));
const HTML = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'self'; img-src 'self' blob:; style-src 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
};
const clampTimeout = (ms) => Math.min(Math.max(Number(ms) || 25_000, 3_000), 120_000);

const handle = async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://mbridge");
  const route = `${req.method} ${pathname}`;

  if (route === "GET /health") return send(res, 200, { ok: true });
  if (route === "GET /icon.png") return send(res, 200, page("icon.png"), { "content-type": "image/png" });
  if (route === "GET /app.js") return send(res, 200, page("app.js"), { "content-type": "text/javascript" });
  if (route === "GET /") return send(res, 200, page(signedIn(req) ? "index.html" : "login.html"), HTML);
  if (route === "POST /login") {
    const { password } = await readJson(req);
    if (!passwordOk(password)) {
      await new Promise((resolve) => setTimeout(resolve, LOGIN_DELAY_MS));
      return send(res, 401, { error: "Wrong password" });
    }
    return send(res, 200, {}, { "set-cookie": `mbridge=${session}; HttpOnly; SameSite=Strict; Path=/` });
  }

  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!signedIn(req) && !(bearer && passwordOk(bearer))) return send(res, 401, { error: "wrong password" });

  if (route === "POST /api/page" || route === "POST /api/hop") {
    const body = await readJson(req);
    const control = new AbortController();
    res.on("close", () => control.abort());
    // Timings only: never log addresses, they hold what was searched for.
    const kind = pathname === "/api/page" ? "page" : "link";
    const started = Date.now();
    const note = (text) => console.log(`${kind} ${Date.now() - started}ms ${text}`);
    let result;
    try {
      result = kind === "page"
        ? await sites.loadPage({ ...body, timeoutMs: clampTimeout(body.timeoutMs) }, control.signal)
        : await sites.hop(body);
    } catch (error) {
      note(`failed: ${error.message}`);
      throw error;
    }
    const outcome = result.location ? "redirect" : `${result.body.length} bytes`;
    note(`HTTP ${result.status}, ${outcome}${res.destroyed ? " (too late, degoog had given up)" : ""}`);
    return send(res, 200, result);
  }
  if (route === "GET /api/status") return send(res, 200, { sites: await sites.list(), hosts: HOSTS });

  const saved = /^\/api\/saved\/([\w.-]+)$/.exec(pathname);
  if (saved && req.method === "GET") {
    const html = sites.saved(saved[1]);
    if (!html) return send(res, 404, { error: "no page from that site yet" });
    return send(res, 200, html, {
      "content-type": "application/octet-stream", // a download, never shown as a page here
      "content-disposition": `attachment; filename="${saved[1]}.html"`,
      "x-content-type-options": "nosniff",
    });
  }

  const view = /^\/api\/view\/([\w.-]+)$/.exec(pathname);
  if (view) {
    const tab = sites.tab(view[1]);
    if (!tab) return send(res, 404, { error: "that site isn't open" });
    if (req.method === "POST") {
      await viewer.input(tab, await readJson(req));
      return send(res, 200, {});
    }
    await viewer.watch(tab);
    const frame = await viewer.frameAfter(Number(searchParams.get("after")) || 0);
    if (!frame) return send(res, 204, "");
    return send(res, 200, frame.data, {
      "content-type": "image/jpeg", "x-frame": frame.n, "x-width": frame.width, "x-height": frame.height,
    });
  }
  send(res, 404, { error: "not found" });
};

createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!req.url.startsWith("/api/page") && !req.url.startsWith("/api/hop")) console.warn(`${req.method} ${req.url.split("?")[0]}: ${error.message}`);
    if (res.headersSent || res.destroyed) return;
    send(res, 502, { error: error.message, needsYou: error instanceof NeedsYou });
  });
}).listen(PORT, () => console.log(`mbridge is ready on port ${PORT}`));

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
