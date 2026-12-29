(() => {
  const id = import.meta.url.match(/\/plugins\/([^/]+)\//)?.[1];
  const list = document.getElementById("results-list");
  if (!id || !list) return;

  const api = `${window.__DEGOOG_BASE_URL__ ?? ""}/api/plugin/${encodeURIComponent(id)}`;
  const HIDDEN = 'a[href^="https://www.google.com/goto?"]';
  const SITE = /^((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+)((?: › [^—]*?)?)(?: — |$)/i; // how the engine starts a description
  const icons = new Map(); // host -> address, or a promise while it's being asked for
  const sites = new WeakMap(); // result row -> { host, path }

  const textNodes = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  };

  const readSite = (row) => {
    if (sites.has(row)) return sites.get(row);
    const snippet = row.querySelector(".result-snippet");
    const found = SITE.exec(snippet?.textContent.trimStart() ?? "");
    if (!found) return null;
    const site = { host: found[1].toLowerCase(), path: found[2] };
    sites.set(row, site);
    // The site gets its own line now, so take it off the description.
    let left = found[0].length + (snippet.textContent.length - snippet.textContent.trimStart().length);
    for (const node of textNodes(snippet)) {
      const cut = Math.min(left, node.data.length);
      node.data = node.data.slice(cut);
      left -= cut;
      if (!left) break;
    }
    return site;
  };

  // LiterallyGoogle and similar themes draw the address as one link per part.
  const relabelParts = (row, host, path) => {
    const cite = row.querySelector(".result-cite");
    const parts = [...(cite?.children ?? [])];
    if (parts.length < 2 || !/^(https?:\/\/)?www\.google\.com$/i.test(parts[0].textContent.trim())) return;
    if (parts[1].textContent.trim() !== "goto") return;
    const [first, last] = parts;
    const secure = first.textContent.trim().startsWith("https");
    first.textContent = `${secure ? "https://" : ""}${host}`;
    if (first.href) first.href = `https://${host}/`;
    // Only the result's own link is known, so every later part opens the result.
    const folders = path.split("›").map((part) => part.trim()).filter(Boolean).map((part) => {
      const crumb = last.cloneNode(false);
      crumb.textContent = part;
      return crumb;
    });
    cite.replaceChildren(first, ...folders);
    cite.style.maxWidth = ""; // the theme had measured the old address
  };

  const relabel = (row, { host, path }) => {
    relabelParts(row, host, path);
    for (const node of textNodes(row)) {
      if (node.parentElement.closest(".result-title, .result-snippet, .result-actions, .result-engines")) continue;
      const text = node.data.trim();
      if (/^(www\.)?google\.com$/i.test(text)) node.data = host.replace(/^www\./, "");
      else if (/^(https?:\/\/)?(www\.)?google\.com\s*(\/|›)\s*goto/i.test(text)) {
        node.data = `${text.startsWith("http") ? "https://" : ""}${host}${path}`;
      }
    }
    // "Block this site" would otherwise block google.com, and every result with it.
    for (const el of row.querySelectorAll('[data-host="www.google.com"]')) el.dataset.host = host;
  };

  const setIcon = (row, host) => {
    const address = icons.get(host);
    const old = row.querySelector('.result-favicon[data-favicon-host="www.google.com"]');
    if (!old || typeof address !== "string") return;
    if (old instanceof HTMLImageElement && address) {
      old.dataset.faviconHost = host;
      old.src = address;
    } else {
      old.dataset.faviconHost = host;
    }
  };

  const askForIcons = async (hosts) => {
    const wait = fetch(`${api}/icons?hosts=${encodeURIComponent(hosts.join(","))}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    for (const host of hosts) icons.set(host, wait);
    const got = await wait;
    for (const host of hosts) icons.set(host, got[host] ?? "");
    update();
  };

  const update = () => {
    const missing = new Set();
    for (const link of list.querySelectorAll(HIDDEN)) {
      const row = link.closest(".result-item");
      const site = row && readSite(row);
      if (!site) continue;
      relabel(row, site);
      if (icons.has(site.host)) setIcon(row, site.host);
      else missing.add(site.host);
    }
    if (missing.size) askForIcons([...missing].slice(0, 30));
  };

  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  }).observe(list, { childList: true, subtree: true, characterData: true });
  update();

  // ---- "Google wants a CAPTCHA solved" notice ----
  const CHECKS_MS = [1500, 4000, 8000, 15_000, 25_000]; // after a search: slow engines fail late
  const RECHECK_MS = 3000; // while the notice is up
  let notice = null;
  let timers = [];

  const BUTTON = "padding:9px 18px;border:0;border-radius:8px;background:#d99a00;color:#1b1400;font:inherit;font-weight:600;text-decoration:none;cursor:pointer";
  const make = (tag, css = "", props = {}) => {
    const el = Object.assign(document.createElement(tag), props);
    el.style.cssText = css;
    return el;
  };
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const post = (path, body) =>
    fetch(`${api}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const askPassword = (box, then) => {
    const form = make("form", "display:flex;flex-wrap:wrap;gap:8px;width:100%");
    const input = make("input", "flex:1;min-width:160px;padding:9px;border:1px solid #d99a00;border-radius:8px;background:transparent;color:inherit;font:inherit", {
      type: "password", required: true, placeholder: "mbridge password", autocomplete: "current-password",
    });
    input.setAttribute("aria-label", "mbridge password");
    const message = make("div", "width:100%");
    message.setAttribute("role", "alert");
    form.append(input, make("button", BUTTON, { textContent: "Continue" }), message);
    form.onsubmit = async (event) => {
      event.preventDefault();
      message.textContent = "";
      const answer = await post("unlock", { password: input.value }).catch(() => null);
      if (answer?.ok) then();
      else message.textContent = (await answer?.json().catch(() => null))?.error ?? "Couldn't reach degoog";
    };
    box.replaceChildren(form);
    input.focus();
  };

  // Shows the waiting page at full size. Drag to move around it, tap to press.
  const solveHere = async (site, box) => {
    const query = `view?site=${encodeURIComponent(site)}`;
    const frame = make("div", "width:100%;height:min(620px,70vh);overflow:auto;border-radius:8px;background:#fff;overscroll-behavior:contain");
    const canvas = make("canvas", "display:block;max-width:none;cursor:pointer", { tabIndex: 0 });
    canvas.setAttribute("aria-label", `Live view of ${site}`);
    const typing = make("form", "display:flex;gap:8px;width:100%");
    const text = make("input", "flex:1;min-width:0;padding:9px;border:1px solid #d99a00;border-radius:8px;background:transparent;color:inherit;font:inherit", {
      placeholder: "If it asks for text, tap its box, then type here", autocomplete: "off",
    });
    text.setAttribute("aria-label", "Text to type into the page");
    typing.append(text, make("button", BUTTON, { textContent: "Type" }));
    frame.append(canvas);

    let sending = Promise.resolve(); // in order, so a release never overtakes its press
    const input = (event) => { sending = sending.then(() => post(query, event)).catch(() => {}); };
    canvas.onclick = (event) => {
      const area = canvas.getBoundingClientRect();
      const at = { x: Math.round(event.clientX - area.left), y: Math.round(event.clientY - area.top) };
      input({ kind: "mouse", type: "mouseMoved", ...at });
      input({ kind: "mouse", type: "mousePressed", ...at });
      input({ kind: "mouse", type: "mouseReleased", ...at });
    };
    typing.onsubmit = (event) => {
      event.preventDefault();
      input({ kind: "text", text: text.value });
      text.value = "";
    };

    let after = 0;
    let shown = false;
    while (box.isConnected) {
      const answer = await fetch(`${api}/${query}&after=${after}`, { cache: "no-store" }).catch(() => null);
      if (answer?.status === 401) return askPassword(box, () => solveHere(site, box));
      if (answer?.status === 409) return check(); // solved
      if (answer?.status !== 200) {
        await pause(answer?.status === 204 ? 0 : 1000);
        continue;
      }
      after = Number(answer.headers.get("x-frame"));
      const image = await createImageBitmap(await answer.blob());
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.style.width = `${answer.headers.get("x-width")}px`;
      canvas.style.height = `${answer.headers.get("x-height")}px`;
      canvas.getContext("2d").drawImage(image, 0, 0);
      if (!shown) box.replaceChildren(frame, typing);
      shown = true;
    }
  };

  let drawn = "";
  const show = (problems) => {
    const key = JSON.stringify(problems);
    if (notice?.isConnected && key === drawn) return; // leave a page that's being solved alone
    drawn = key;
    notice ??= make(
      "div",
      "margin:12px 0;padding:12px 14px;border:1px solid #d99a00;border-radius:10px;background:rgba(217,154,0,.16);color:inherit;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;font-size:16px;line-height:1.4",
    );
    notice.replaceChildren(
      ...problems.map(({ site, problem, link, here }) => {
        const part = make("div", "display:grid;grid-template-columns:minmax(0,1fr);gap:10px");
        const text = make("div", "", { textContent: `${site} ${problem}.` });
        text.setAttribute("role", "status");
        const box = make("div", "display:flex;flex-wrap:wrap;gap:8px");
        if (here) {
          const button = make("button", BUTTON, { type: "button", textContent: "Solve it here" });
          button.onclick = () => {
            button.disabled = true;
            button.textContent = "Opening…";
            solveHere(site, box);
          };
          box.append(button);
        } else if (link) {
          box.append(make("a", BUTTON, { href: link, target: "_blank", rel: "noopener", textContent: "Open it" }));
        }
        part.append(text, box);
        return part;
      }),
    );
    if (!notice.isConnected) list.before(notice);
  };

  // Reloading would show the empty answer degoog saved, so use its own retry link.
  const searchAgain = () => {
    const retry = document.querySelector('.engine-retry-link[data-engine*="mbridge-google"]');
    if (retry) retry.click();
    else location.reload();
    schedule();
  };

  const check = async () => {
    const answer = await fetch(`${api}/problems`, { cache: "no-store" }).catch(() => null);
    if (!answer?.ok) return;
    const problems = await answer.json();
    if (problems.length) {
      timers.forEach(clearTimeout);
      timers = [setTimeout(check, RECHECK_MS)];
      show(problems);
    } else if (notice?.isConnected) {
      notice.remove();
      searchAgain();
    }
  };
  const schedule = () => {
    timers.forEach(clearTimeout);
    timers = CHECKS_MS.map((ms) => setTimeout(check, ms));
  };

  // A new search or tab changes the address without loading a new page.
  let address = location.href;
  setInterval(() => {
    if (location.href === address) return;
    address = location.href;
    if (!notice?.isConnected) schedule();
  }, 500);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && notice?.isConnected) check();
  });
  schedule();
})();
