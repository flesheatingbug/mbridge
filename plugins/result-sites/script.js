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

  const show = (problems) => {
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("role", "status");
      notice.style.cssText =
        "margin:12px 0;padding:12px 14px;border:1px solid #d99a00;border-radius:10px;background:rgba(217,154,0,.16);color:inherit;display:grid;gap:10px;justify-items:start;font-size:16px;line-height:1.4";
    }
    notice.replaceChildren(
      ...problems.flatMap(({ site, problem, link }) => {
        const text = document.createElement("div");
        const solvable = site !== "mbridge";
        text.textContent = `${site} ${problem}.${solvable && !link ? " Open mbridge's web page to do it." : ""}`;
        if (!link) return [text];
        const button = document.createElement("a");
        button.href = link;
        button.target = "_blank";
        button.rel = "noopener";
        button.textContent = "Open it";
        button.style.cssText = "padding:9px 18px;border-radius:8px;background:#d99a00;color:#1b1400;font-weight:600;text-decoration:none";
        return [text, button];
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
