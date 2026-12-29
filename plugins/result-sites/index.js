// Two helpers for the search page: the real site's name and icon on Google (mbridge) results,
// and a notice where you can solve a CAPTCHA. script.js does the page work.
const HOST = /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;
const MAX_HOSTS = 30;
const SHARED = Symbol.for("flesheatingbug.mbridge"); // set by the mbridge transport
const COOKIE = "mbridge_view";
const COOKIE_SECONDS = 30 * 86400;
const WRONG_DELAY_MS = 1000;
const MAX_WAITING = 5;
let askPassword = true;
let waiting = 0;
let turn = Promise.resolve();
let signIcon = () => "";

const error = (status, message) => Response.json({ error: message }, { status });
const unlocked = (request) => {
  if (!askPassword) return true;
  const cookies = (request.headers.get("cookie") ?? "").split(/;\s*/);
  const ticket = cookies.find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return Boolean(globalThis[SHARED]?.ticketOk?.(ticket));
};
const isJson = (request) => /^application\/json/.test(request.headers.get("content-type") ?? "");
const siteIn = (request) => {
  const site = new URL(request.url).searchParams.get("site") ?? "";
  return /^[\w.-]+$/.test(site) ? site : "";
};

// The page being solved shows the search and the home IP address, so it needs the mbridge password.
const unlock = async (request) => {
  if (!isJson(request)) return error(415, "send JSON");
  if (!globalThis[SHARED]?.newTicket) return error(503, "Update the mbridge transport in degoog's Store");
  const { password } = await request.json().catch(() => ({}));
  if (waiting >= MAX_WAITING) return error(429, "Too many tries. Wait a moment");
  // One guess at a time, and a pause after each wrong one.
  waiting++;
  const guess = turn.then(async () => {
    if (globalThis[SHARED]?.passwordOk?.(password)) return true;
    await new Promise((resolve) => setTimeout(resolve, WRONG_DELAY_MS));
    return false;
  });
  turn = guess.catch(() => {}).finally(() => waiting--);
  if (!(await guess)) return error(401, "Wrong password");
  const secure = request.headers.get("x-forwarded-proto") === "https" || request.url.startsWith("https:");
  const cookie = `${COOKIE}=${globalThis[SHARED].newTicket(COOKIE_SECONDS)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_SECONDS}${secure ? "; Secure" : ""}`;
  return Response.json({}, { headers: { "set-cookie": cookie } });
};

const EVENTS = ["mouse", "text"]; // all that solving needs

const view = async (request, event) => {
  if (!unlocked(request)) return error(401, "Enter the mbridge password");
  const after = new URL(request.url).searchParams.get("after");
  const answer = await globalThis[SHARED]?.view?.(siteIn(request), { after, event });
  if (!answer) return error(409, "Nothing to solve");
  const headers = { "cache-control": "no-store" };
  for (const name of ["content-type", "x-frame", "x-width", "x-height"]) {
    if (answer.headers.has(name)) headers[name] = answer.headers.get(name);
  }
  return new Response(answer.status === 204 ? null : await answer.arrayBuffer(), { status: answer.status, headers });
};

export default {
  name: "mbridge search page",
  description: "Shows real site names and icons on Google (mbridge) results, and a notice when Google wants a CAPTCHA solved.",
  trigger: "mbridge",
  settingsSchema: [
    {
      key: "askPassword",
      label: "Ask for the mbridge password before showing a CAPTCHA",
      type: "toggle",
      default: "true",
      description: "Turn this off and anyone who can open this degoog can solve it. They'll also see your home IP address and the search that caused it.",
    },
  ],
  configure(settings) {
    // Stays on unless it was clearly turned off.
    askPassword = !(settings.askPassword === false || settings.askPassword === "false");
  },
  init(context) {
    signIcon = context.signFaviconUrl;
  },
  execute() {
    return {
      title: "mbridge search page",
      html: '<div class="command-result"><p>Site names and CAPTCHA notices are on.</p></div>',
    };
  },
};

export const routes = [
  {
    method: "get",
    path: "problems",
    handler: async () => {
      const shared = globalThis[SHARED];
      const problems = (await shared?.()) ?? [];
      return Response.json(problems.map((p) => ({ ...p, here: Boolean(shared.view) && p.site !== "mbridge" })));
    },
  },
  { method: "post", path: "unlock", handler: unlock },
  { method: "get", path: "view", handler: (request) => view(request) },
  {
    method: "post",
    path: "view",
    handler: async (request) => {
      const event = isJson(request) ? await request.json().catch(() => null) : null;
      return EVENTS.includes(event?.kind) ? view(request, event) : error(400, "Not allowed");
    },
  },
  {
    method: "get",
    path: "icons",
    handler: (request) => {
      const asked = (new URL(request.url).searchParams.get("hosts") ?? "").toLowerCase().split(",");
      const hosts = asked.filter((host) => HOST.test(host)).slice(0, MAX_HOSTS);
      return Response.json(Object.fromEntries(hosts.map((host) => [host, signIcon(`https://${host}/`)])));
    },
  },
];
