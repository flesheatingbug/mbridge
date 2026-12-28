// Shows the real site's name and icon on Google (mbridge) results. script.js does the page
// work; this half hands it signed icon addresses, which degoog needs before it serves an icon.
const HOST = /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;
const MAX_HOSTS = 30;
let signIcon = () => "";

export default {
  name: "mbridge site names",
  description: "Shows the real site's name and icon on Google (mbridge) results.",
  trigger: "mbridge",
  settingsSchema: [],
  init(context) {
    signIcon = context.signFaviconUrl;
  },
  execute() {
    return {
      title: "mbridge site names",
      html: '<div class="command-result"><p>Google (mbridge) results show the real site\'s name and icon.</p></div>',
    };
  },
};

export const routes = [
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
