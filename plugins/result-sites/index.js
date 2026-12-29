// Two helpers for the search page: the real site's name and icon on Google (mbridge) results,
// and a notice when mbridge needs you, such as for a CAPTCHA. script.js does the page work.
const HOST = /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;
const MAX_HOSTS = 30;
const SHARED = Symbol.for("flesheatingbug.mbridge"); // set by the mbridge transport
let signIcon = () => "";

export default {
  name: "mbridge search page",
  description: "Shows real site names and icons on Google (mbridge) results, and a notice when Google wants a CAPTCHA solved.",
  trigger: "mbridge",
  settingsSchema: [],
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
    handler: async () => Response.json((await globalThis[SHARED]?.()) ?? []),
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
