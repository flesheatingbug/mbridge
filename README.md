# mbridge

A browser in a container that loads search pages for [degoog](https://github.com/degoog-org/degoog).
degoog asks it for a page, it opens the page in a real Chromium window, and it sends the HTML back.
Cookies never leave the container.

## Install

**The container**

1. Paste [`compose.yml`](compose.yml) into a new Dockhand stack (or any Compose setup).
2. Set `MBRIDGE_PASSWORD` (12 characters or more) and `APPDATA` in the stack's environment variables, then deploy.
3. Open `http://<server address>:4488`, sign in, and press **Load** to test a page.

It expects a Docker network called `myown`. Change the name at the bottom of the file if yours is different.

**degoog**

1. In degoog's Store, add `https://github.com/flesheatingbug/mbridge` and install **mbridge**.
2. Go to Settings > Transports > mbridge > Configure. Enter `http://mbridge:4488` and the password.
   If degoog isn't on the same Docker network, use `http://<server address>:4488`.
3. In the Store, install the **Google (mbridge)** engine and turn it on. It covers web, videos and images, so turn off
   degoog's own Google engines.

4. Install the **mbridge search page** plugin too. It shows each result's real site name and icon instead of google.com,
   and a notice when a site wants a CAPTCHA solved. For its button to work, fill in **Address to open in your browser** in
   the mbridge transport's settings.

Google hides result links behind `google.com/goto` and makes anyone who opens many at once wait. **Google (mbridge)**
leaves them alone until you click one, so results come back as fast as the page loads. In return, those results can't be
merged with the same page from other engines, and Google sees which result you click.

## Updates

Pull the image again and redeploy the stack. A new `latest` is built on every change here, and once a week
so Chromium gets its security fixes. The transport updates from degoog's Store.

## When a site wants a CAPTCHA

degoog shows "wants a CAPTCHA solved" for that engine. Open `http://<server address>:4488`, press **Fix it**,
solve it in the live view, and search again. mbridge stops asking that site for pages until you do.

## When there are no results

degoog shows the reason next to the engine's name. If it says no results were found in Google's page, press **Save page**
on mbridge's web page to download what Google sent. It contains your search and may show your rough location.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `MBRIDGE_PASSWORD` | none | Needed by degoog and the web page. At least 12 characters. |
| `PUID`, `PGID` | `1000`, `1000` | User the browser runs as, and owner of the config folder. |
| `MBRIDGE_SITES` | Google, Bing, DuckDuckGo, Startpage, Brave, Ecosia | Comma-separated hosts it may open for degoog. Replaces the default list. |
| `CHROMIUM_ARGS` | none | Extra Chromium flags. |

## What it stores

Only the browser's cookies are written to `/config`. The rest of its profile (history, cache, open tabs) and the last page
(for **Save page**) stay in memory and are gone after a restart. The log has times and sizes, never addresses. To clear
the cookies too, stop the container, delete `cookies` in its config folder, and start it again.

## Limits

- It doesn't disguise itself or solve CAPTCHAs. A site can still block it.
- Automated searching is against Google's terms.
- Only GET pages work, so engines that send forms need another transport.
- Keep port 4488 on your own network. Whoever has the password controls the browser. Don't sign in to accounts in it.
- Chromium runs without its own sandbox, because Docker's default rules block it. The container is the boundary.

## API

Send `Authorization: Bearer <password>` and a JSON body.

- `POST /api/page` `{url, selector?, failPath?, timeoutMs?}` returns `{status, url, type, body}`.
- `POST /api/hop` `{url}` makes one request inside the site's open page and returns where it redirects.
