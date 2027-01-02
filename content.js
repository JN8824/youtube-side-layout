/* YouTube Side Layout
 *
 * Rearranges the watch page into a Shorts-style hybrid layout:
 *
 *   +----------------------------+  +---------------+
 *   |                            |  | Description   |
 *   |           Video            |  | panel: text + |
 *   |                            |  | views/date/   |
 *   +----------------------------+  | hashtags      |
 *   | Watch next / Recommended   |  +---------------+
 *   | (thumbnail grid, titles    |  | Comments      |
 *   |  underneath, loads more    |  | (scrollable,  |
 *   |  as you scroll)            |  |  own height)  |
 *   +----------------------------+  +---------------+
 *
 * How it works:
 *  1. Builds a Shorts-style description panel at the top of the right
 *     sidebar: title, description, channel row (name + subs + subscribe
 *     button), action row (like/share/...), and the views/date/hashtags
 *     bar — all moved out from under the video, so the left column holds
 *     only the player and the recommended-videos grid.
 *  2. Moves the comments section into the right sidebar below it; the
 *     sidebar has a fixed height, so the comments scroll on their own.
 *  3. Moves the related / "up next" videos into the left column, under
 *     the player, as a responsive thumbnail grid with titles underneath
 *     (content.css), hides the "All / Related / For you" filter chips,
 *     and keeps YouTube's own loader appending more videos as you scroll.
 *
 * YouTube is a single-page app that re-renders aggressively, so the
 * arrangement is re-applied on navigation events, DOM changes, and on
 * a light interval as a safety net. Stale copies left over from a
 * previous video are cleaned out of the panel.
 */
(() => {
  "use strict";

  const SIDEBAR_FLAG = "data-yt-side-layout";
  const MOVED_FLAG = "data-yt-moved";
  const PANEL_ID = "yt-side-desc-panel";

  // Watch pages live at /watch?v=...; live streams also render the same
  // watch page at /@Channel/live, so treat trailing /live as a watch page.
  const isWatchPage = () =>
    (location.pathname === "/watch" &&
      new URLSearchParams(location.search).has("v")) ||
    /\/live\/?$/.test(location.pathname);

  // The ACTIVE watch page. YouTube's SPA keeps the previous page (home /
  // search = ytd-browse) in the DOM, hidden — and the home grid ALSO has
  // elements with #primary / #secondary ids. Document-wide lookups such as
  // querySelector("#secondary") therefore matched the hidden browse page
  // when arriving from the homepage: the panel, comments and related list
  // were moved into that invisible tree and the visible watch page rendered
  // as just the player + header. Scope every lookup to the visible
  // ytd-watch-flexy instead.
  function getWatchRoot() {
    const flexies = [...document.querySelectorAll("ytd-watch-flexy")];
    for (const f of flexies) {
      if (f.hasAttribute("hidden")) continue;
      if (getComputedStyle(f).display === "none") continue;
      const r = f.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return f;
    }
    return flexies.find((f) => !f.hasAttribute("hidden")) || flexies[0] || null;
  }

  const findDescription = (root) =>
    root.querySelector("#description-inline-expander") ||
    root.querySelector("ytd-watch-metadata #description") ||
    root.querySelector("ytd-watch-metadata ytd-text-inline-expander");

  // The video title, the channel row (name + subs + subscribe button) and
  // the action row (like/share/...) all move into the description panel,
  // Shorts-style, so nothing is left under the video but the player and
  // the recommended-videos grid.
  const findTitle = (root) =>
    root.querySelector("ytd-watch-metadata h1") ||
    root.querySelector(`#${PANEL_ID} h1`);
  const findOwner = (root) =>
    root.querySelector("ytd-watch-metadata #owner") ||
    root.querySelector(`#${PANEL_ID} #owner`);
  const findActions = (root) =>
    root.querySelector("ytd-watch-metadata #actions") ||
    root.querySelector(`#${PANEL_ID} #actions`);

  // --- Recommended-videos cards ------------------------------------------
  // Current YouTube renders recommendation items as <yt-lockup-view-model>
  // (the SAME component the homepage uses): it already carries the
  // thumbnail with duration badge + hover preview, the channel avatar, the
  // channel name, the verified badge, views + age, the ⋮ menu and the
  // hover feedback box. In the watch sidebar it is laid out horizontally
  // (thumbnail left, text right); on the homepage it is laid out vertically
  // (thumbnail on top, title + channel row underneath).
  //
  // So instead of building custom cards (which lost all of that), swap the
  // lockup's layout classes to the homepage "vertical" set and let
  // content.css force the column layout. Everything else (hover previews,
  // menus, badges) stays native and keeps working.
  //
  // Older/other renderer shapes fall back to the original simple card
  // builder.

  const ITEM_LINK = 'a[href*="watch"]';
  const ITEM_THUMB =
    "img, yt-content-image, yt-img-shadow, ytd-thumbnail, yt-image-element";

  // The element that directly holds the video items. Prefer an already
  // flagged grid (stable across passes), then known ids. Otherwise find it
  // structurally: the smallest ancestor of the first source link that also
  // contains a second link. (Older YouTube wrapped items in custom
  // elements so a tag-name climb worked; the current renderer family wraps
  // them in plain <div>s, which broke that.)
  function findGridContainer(related) {
    const flagged = related.querySelector(
      "[data-yt-grid]:not([data-yt-card-source])"
    );
    if (flagged) return flagged;
    // Structural pick: the deepest element whose direct children are
    // themselves item wrappers (each holding a watch link). That is the
    // list level; shelves/wrappers above it also qualify but are shallower.
    let best = null;
    let bestDepth = -1;
    const candidates = [related, ...related.querySelectorAll("div")];
    for (const el of candidates) {
      let itemKids = 0;
      for (const c of el.children) if (c.querySelector(ITEM_LINK)) itemKids++;
      if (itemKids < 2) continue;
      let depth = 0;
      for (let a = el; a && a !== related; a = a.parentElement) depth++;
      if (depth > bestDepth) {
        bestDepth = depth;
        best = el;
      }
    }
    return best;
  }

  // A direct child is a single video item when every watch link inside it
  // points at the SAME video (a wrapper/shelf holds several distinct video
  // ids). Counting image nodes was too brittle: current YouTube lockups
  // include a hover-preview animation with 4+ image elements.
  function distinctVideoIds(child) {
    const ids = new Set();
    for (const a of child.querySelectorAll(ITEM_LINK)) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/[?&]v=([^&#]+)/);
      ids.add(m ? m[1] : href);
    }
    return ids;
  }

  function isVideoItem(child) {
    if (
      child.hasAttribute("data-yt-card") ||
      child.hasAttribute("data-yt-card-source")
    )
      return false;
    if (!child.querySelector(ITEM_LINK) || !child.querySelector(ITEM_THUMB))
      return false;
    // Safety valve: never convert a huge wrapper.
    if (child.querySelectorAll(ITEM_LINK).length > 12) return false;
    return distinctVideoIds(child).size === 1;
  }

  // Re-class a native lockup into the homepage vertical layout. Idempotent
  // (runs on every pass so YouTube re-renders inside the card stay styled).
  function restyleLockup(lock) {
    const host = lock.querySelector(".ytLockupViewModelHost");
    if (host) {
      host.classList.remove(
        "ytLockupViewModelHorizontal",
        "ytLockupViewModelCompact",
        "ytLockupViewModelUpdatedCompactPadding",
        "ytLockupViewModelResponsiveTypography"
      );
      host.classList.add(
        "ytLockupViewModelVertical",
        "ytLockupViewModelRichGridLegacyMargin"
      );
    }
    const meta = lock.querySelector("yt-lockup-metadata-view-model");
    if (meta) {
      meta.classList.remove(
        "ytLockupMetadataViewModelHorizontal",
        "ytLockupMetadataViewModelTitleMaxLines3",
        "ytLockupMetadataViewModelCompact",
        "ytLockupMetadataViewModelMoveLockupOverflowMenuToBottomRight",
        "ytLockupMetadataViewModelResponsiveTypography"
      );
      meta.classList.add(
        "ytLockupMetadataViewModelVertical",
        "ytLockupMetadataViewModelStandard",
        "ytLockupMetadataViewModelTypographyBump",
        "ytLockupMetadataViewModelRichGridLegacyTypography"
      );
    }
    const cm = lock.querySelector("yt-content-metadata-view-model");
    if (cm) cm.classList.add("ytContentMetadataViewModelMediumText");
    // The horizontal variant sets the thumbnail width inline (e.g. 62.5%);
    // the vertical card wants it full width.
    const ci = lock.querySelector(".ytLockupViewModelContentImage");
    if (ci && ci.style.width) ci.style.removeProperty("width");
  }

  // Convert every un-carded item in `container` into a card. Returns how
  // many items are now cards.
  function cardPass(container) {
    let made = 0;
    let converted = 0;
    for (const child of Array.from(container.children)) {
      // Preferred: keep the native lockup and restyle it as a vertical card.
      if (
        child.tagName === "YT-LOCKUP-VIEW-MODEL" &&
        !child.hasAttribute("data-yt-card-source") &&
        child.querySelector(ITEM_LINK) &&
        distinctVideoIds(child).size === 1 &&
        child.querySelectorAll(ITEM_LINK).length <= 12
      ) {
        if (!child.hasAttribute("data-yt-card")) converted++;
        child.setAttribute("data-yt-card", "");
        restyleLockup(child);
        made++;
        continue;
      }

      if (!isVideoItem(child)) continue;

      // Legacy renderer fallback: build a simple card (moved thumbnail +
      // title) and hide the original item.
      const link = child.querySelector(ITEM_LINK);
      const thumb = child.querySelector(ITEM_THUMB);
      const titleText = (
        (child.querySelector("#video-title, h3") || {}).textContent ||
        link.getAttribute("aria-label") ||
        link.textContent ||
        ""
      ).trim();

      const card = document.createElement("a");
      card.className = "yt-rec-card";
      card.href = link.getAttribute("href");
      card.title = titleText;
      card.setAttribute("data-yt-card", "");

      // The thumbnail NODE is moved (not cloned): YouTube's lazy image
      // loader only fills nodes that are actually part of the layout.
      card.appendChild(thumb);

      const t = document.createElement("span");
      t.className = "yt-rec-title";
      t.textContent = titleText;
      card.appendChild(t);

      container.insertBefore(card, child);
      child.setAttribute("data-yt-card-source", "");
      converted++;
      made++;
    }
    if (made) container.setAttribute("data-yt-grid", "");
    return converted;
  }

  function buildCards(related) {
    let container = findGridContainer(related);
    if (!container) return;
    // If the climb landed inside a single item (its thumb+title links sit
    // side by side), walk up until a level is found that yields cards.
    let converted = cardPass(container);
    let hops = 0;
    while (converted === 0 && container !== related && hops < 6) {
      container = container.parentElement;
      converted = cardPass(container);
      hops++;
    }
  }

  // --- Shorts shelf header -------------------------------------------------
  // The Shorts shelf YouTube embeds in the recommendations ships its header
  // ("Shorts" + the red Shorts icon) but hides it with hide-shelf-header.
  // Drop the attribute so it shows like the homepage Shorts row.
  function revealShelfHeaders(related) {
    for (const shelf of related.querySelectorAll(
      "[data-yt-grid] > ytd-reel-shelf-renderer[hide-shelf-header]"
    )) {
      shelf.removeAttribute("hide-shelf-header");
    }
  }

  // --- Shorts hover preview ------------------------------------------------
  // YouTube's homepage Shorts row shows an animated preview when a Short card
  // is hovered; the reel shelf widget used inside the watch recommendations
  // doesn't. YouTube offers no hover-preview asset for Shorts (no signed
  // an_webp; embeds error 153), so build the preview from the video's own
  // storyboard sprites: fetch the Short's watch page HTML (same-origin,
  // cached per id), parse the storyboard spec, and cycle the sprite frames
  // inside the thumbnail on hover. Removed on mouseleave.
  function parseStoryboards(html) {
    const found = html.match(/https:\/\/i\.ytimg\.com\/sb\/[^"\\]+/);
    if (!found) return null;
    const parts = found[0].split("|");
    if (parts.length < 2) return null;
    const base = parts[0];
    const levels = parts.slice(1);
    const idx = levels.length - 1;
    const lv = levels[idx].split("#");
    const cols = +lv[3];
    const rows = +lv[4];
    const count = +lv[2];
    const interval = +lv[5];
    if (!cols || !rows || !count) return null;
    const nameT = lv[6] || "default";
    const rsF = lv.find((x) => x.startsWith("rs$")) || "";
    const rs = rsF ? rsF.slice(3) : "";
    // Storyboard levels are 0-based: levels[0] -> storyboard3_L0/...
    const L = idx;
    const perSheet = cols * rows;
    const sheets = Math.ceil(count / perSheet);
    const urls = [];
    for (let s = 0; s < sheets; s++) {
      urls.push(
        base.replace("$L", String(L)).replace("$N", nameT.replace("$M", String(s))) +
          (rs ? "&rs=" + rs : "")
      );
    }
    for (const u of urls) {
      try {
        new Image().src = u; // warm the cache
      } catch (_) {
        /* ignore */
      }
    }
    return { cols, rows, count, interval, urls };
  }

  const storyboardCache = new Map();
  function getStoryboard(id) {
    if (!storyboardCache.has(id)) {
      const p = fetch("https://www.youtube.com/watch?v=" + id, {
        credentials: "include",
      })
        .then((r) => r.text())
        .then(parseStoryboards)
        .catch(() => null);
      storyboardCache.set(id, p);
    }
    return storyboardCache.get(id);
  }

  function stopShortsPreview(host) {
    const old = host.querySelector(".yt-shorts-preview");
    if (!old) return;
    if (old.__timer) clearInterval(old.__timer);
    old.remove();
  }

  function startShortsPreview(host, sb) {
    stopShortsPreview(host);
    const el = document.createElement("div");
    el.className = "yt-shorts-preview";
    el.style.backgroundSize = sb.cols * 100 + "% " + sb.rows * 100 + "%";
    host.appendChild(el);
    const perSheet = sb.cols * sb.rows;
    let frame = 0;
    const show = () => {
      const sheet = Math.min(Math.floor(frame / perSheet), sb.urls.length - 1);
      const cell = frame % perSheet;
      const col = cell % sb.cols;
      const row = Math.floor(cell / sb.cols);
      el.style.backgroundImage = "url(" + sb.urls[sheet] + ")";
      el.style.backgroundPosition =
        (sb.cols > 1 ? (col / (sb.cols - 1)) * 100 : 0) +
        "% " +
        (sb.rows > 1 ? (row / (sb.rows - 1)) * 100 : 0) +
        "%";
    };
    show();
    const step = Math.max(260, Math.min(600, Math.round((sb.interval || 800) / 2)));
    el.__timer = setInterval(() => {
      frame = (frame + 1) % sb.count;
      show();
    }, step);
  }

  function attachShortsPreview(related) {
    const links = related.querySelectorAll(
      "[data-yt-grid] > ytd-reel-shelf-renderer ytm-shorts-lockup-view-model-v2 a[href*='/shorts/'], " +
        "[data-yt-grid] > ytd-reel-shelf-renderer ytm-shorts-lockup-view-model a[href*='/shorts/']"
    );
    for (const a of links) {
      if (a.hasAttribute("data-yt-preview-bound")) continue;
      const m = (a.getAttribute("href") || "").match(/\/shorts\/([A-Za-z0-9_-]{6,})/);
      if (!m) continue;
      a.setAttribute("data-yt-preview-bound", "");
      const id = m[1];
      const host =
        a.querySelector(".shortsLockupViewModelHostThumbnailParentContainer") ||
        a;
      let token = 0;
      a.addEventListener("mouseenter", () => {
        const my = ++token;
        getStoryboard(id).then((sb) => {
          if (!sb || token !== my || !a.matches(":hover")) return;
          startShortsPreview(host, sb);
        });
      });
      a.addEventListener("mouseleave", () => {
        token++;
        stopShortsPreview(host);
      });
    }
  }

  // --- Infinite scroll -----------------------------------------------------
  // YouTube's own continuation item drives loading as you scroll the page;
  // the extension only nudges it when the page is at the bottom and a
  // visible enabled "Show more" button is waiting for a click (YouTube's
  // auto-load sometimes leaves it in manual mode). Never click while the
  // spinner is showing, so only one request can be in flight.
  let loadMoreAt = 0;

  function maybeLoadMore(related) {
    if (!related) return;
    const doc = document.documentElement;
    const nearBottom =
      window.innerHeight + window.scrollY >= doc.scrollHeight - 900;
    if (!nearBottom) return;
    const now = Date.now();
    if (now - loadMoreAt < 1500) return;

    const conts = [...related.querySelectorAll("ytd-continuation-item-renderer")];
    let btn = null;
    for (const c of conts) {
      const b = c.querySelector(
        'button[aria-label="Show more"], #button button, ytd-button-renderer button'
      );
      if (!b || b.disabled) continue;
      // Only a visible button (idle state) — hidden button = spinner active.
      const r = b.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      btn = b;
      break;
    }
    if (!btn) return;
    loadMoreAt = now;
    try {
      btn.click();
    } catch (_) {
      /* ignore */
    }
  }

  // The related-videos section. Known tags first; if YouTube has renamed
  // them, fall back to the top-level block of #secondary that holds the
  // video items. Also recognises a section we already moved ourselves.
  function findRelated(root) {
    const moved = root.querySelector("#primary > [" + MOVED_FLAG + "]");
    if (moved) return moved;
    let r =
      root.querySelector("ytd-watch-next-secondary-results-renderer") ||
      root.querySelector("#related");
    if (r) return r;
    const items = [...root.querySelectorAll(
      "ytd-compact-video-renderer, ytd-lockup-video-renderer, " +
        "ytd-video-renderer, yt-lockup-view-model"
    )].filter((el) => !el.closest("#primary"));
    if (items.length < 2) return null;
    const secondary = root.querySelector("#secondary");
    if (secondary) return topLevelContaining(secondary, items[0]);
    return topLevelContaining(root, items[0]);
  }

  // When the channel is already subscribed, YouTube swaps the subscribe
  // button for a "Subscribed" button plus a notification bell. The user
  // wants only the bell: hide the subscribed-state button when a bell is
  // actually present. Decide per BUTTON: the renderer's textContent includes
  // BOTH state labels, so testing the renderer's text as a whole hid the
  // plain "Subscribe" button on channels the user is NOT subscribed to.
  const HIDE_SUB_ATTR = "data-yt-hide-subscribed-btn";
  function handleSubscribe(owner) {
    try {
      const renderer =
        owner &&
        owner.querySelector(
          "ytd-subscribe-button-renderer, #subscribe-button, ytd-subscribe-button"
        );
      if (!renderer) return;
      const bell =
        renderer.querySelector(
          'yt-icon-button[aria-label*="notification" i], [aria-label*="bell" i], #notification-preference-toggle-button, #notification-preference-button'
        ) ||
        owner.querySelector(
          'yt-icon-button[aria-label*="notification" i], [aria-label*="bell" i]'
        );
      for (const b of renderer.querySelectorAll("button, tp-yt-paper-button")) {
        const text = (b.textContent || "").trim();
        if (/^Subscribe\b/i.test(text)) {
          // Plain subscribe state: always visible.
          b.removeAttribute(HIDE_SUB_ATTR);
        } else if (/^Subscribed\b/i.test(text)) {
          // Subscribed state: keep only the bell when one is rendered.
          if (bell) b.setAttribute(HIDE_SUB_ATTR, "");
          else b.removeAttribute(HIDE_SUB_ATTR);
        }
      }
    } catch (_) {
      /* ignore */
    }
  }

  // --- Live chat in single-column mode ----------------------------------
  // In its two-column layout YouTube renders the chat inside the sidebar's
  // #secondary-inner. In single-column mode (<= ~1000px, YouTube's own
  // responsive layout) it parks the chat in #primary-inner #below instead
  // and leaves #secondary-inner empty, so our sidebar had no chat. Move the
  // chat container into the sidebar so it behaves like the wide layout.
  function ensureLiveChat(root, secondary) {
    const chat = root.querySelector("ytd-live-chat-frame#chat, ytd-live-chat-frame");
    if (!chat) return;
    const inner = secondary.querySelector(":scope > #secondary-inner");
    if (!inner || inner.contains(chat)) return;
    const holder = chat.closest("#chat-container") || chat;
    if (holder.closest("#below") || holder.parentElement !== inner) {
      inner.appendChild(holder);
    }
  }

  // --- Sidebar modes (live chat) + resizable divider ----------------------
  // Sets flags used by content.css:
  //  - data-yt-live-chat: a live chat frame exists (fills the sidebar below
  //    the description panel, and replaces the comments node)
  //  - data-yt-has-inner: #secondary-inner holds real content (chat or a
  //    playlist panel); otherwise it's hidden in the narrow layout.
  function updateSecondaryFlags(root, secondary) {
    const chat = root.querySelector("ytd-live-chat-frame#chat, ytd-live-chat-frame");
    if (chat) secondary.setAttribute("data-yt-live-chat", "");
    else secondary.removeAttribute("data-yt-live-chat");
    const inner = secondary.querySelector(":scope > #secondary-inner");
    const hasInner = !!(
      inner &&
      (chat ||
        (inner.querySelector("ytd-playlist-panel-renderer") &&
          inner.getBoundingClientRect().height > 20))
    );
    if (hasInner) secondary.setAttribute("data-yt-has-inner", "");
    else secondary.removeAttribute("data-yt-has-inner");
  }

  // Draggable divider between the left column (video + recs) and the right
  // sidebar (description + comments/chat), used in the wide (maximised)
  // layout only. The width is kept in a CSS variable on #columns and saved
  // to localStorage so it survives reloads / navigation.
  const RESIZE_KEY = "ytSideWidthPx";
  const DEFAULT_SIDE = 700;
  const MIN_SIDE = 320;
  const MIN_MAIN = 860; // keep enough room for the player + grid
  const RESIZER_W = 16;
  let sidePx = DEFAULT_SIDE;
  let resizingNow = false;
  try {
    const saved = parseInt(localStorage.getItem(RESIZE_KEY) || "", 10);
    if (saved > 0) sidePx = saved;
  } catch (_) {
    /* localStorage unavailable */
  }

  function makeChevron(left) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 8 12");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", left ? "M6.5 1 1.5 6l5 5" : "M1.5 1l5 5-5 5");
    svg.appendChild(path);
    return svg;
  }

  function clampSideWidth(cols, w) {
    const colsW = cols.clientWidth || window.innerWidth;
    // Narrow (split-window) layout: the sidebar is full width underneath the
    // video and CSS ignores --yt-side-w, so don't clamp to the wide minimum.
    if (window.innerWidth <= 1500) return Math.round(w);
    const max = Math.max(MIN_SIDE, colsW - MIN_MAIN - RESIZER_W);
    return Math.round(Math.min(Math.max(w, MIN_SIDE), max));
  }

  function ensureResizer(root) {
    const cols = root.querySelector("#columns");
    const primary = root.querySelector("#primary");
    const secondary = root.querySelector("#secondary");
    if (!cols || !primary || !secondary) return;

    let rz = cols.querySelector(":scope > #yt-side-resizer");
    if (!rz) {
      rz = document.createElement("div");
      rz.id = "yt-side-resizer";
      rz.setAttribute("data-yt-resizer", "");
      rz.title = "Drag to resize \u00b7 double-click to reset";
      const track = document.createElement("div");
      track.className = "yt-resizer-track";
      const grip = document.createElement("div");
      grip.className = "yt-resizer-grip";
      grip.appendChild(makeChevron(true));
      grip.appendChild(makeChevron(false));
      track.appendChild(grip);
      rz.appendChild(track);

      let drag = null;
      let raf = 0;
      let pendingW = 0;
      let lastUpAt = 0;

      rz.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        // Double-click (two quick clicks on the divider) resets the width.
        if (Date.now() - lastUpAt < 400) {
          lastUpAt = 0;
          sidePx = DEFAULT_SIDE;
          try {
            localStorage.removeItem(RESIZE_KEY);
          } catch (_) {
            /* ignore */
          }
          const colsEl = rz.parentElement;
          if (colsEl) colsEl.style.removeProperty("--yt-side-w");
          ensureResizer(root);
          return;
        }
        e.preventDefault();
        const sec = rz.parentElement && rz.parentElement.querySelector("#secondary");
        if (!sec) return;
        drag = {
          startX: e.clientX,
          startW: sec.getBoundingClientRect().width,
          cols: rz.parentElement,
        };
        // Freeze the recommendations grid column count for the duration of
        // the drag so cards scale as blocks instead of re-wrapping mid-drag.
        try {
          const rootEl = rz.closest("ytd-watch-flexy") || document;
          const grid = rootEl.querySelector("[data-yt-grid]");
          const gcs = grid ? getComputedStyle(grid).gridTemplateColumns : "";
          const n = gcs ? gcs.split(" ").filter((s) => s && s !== "none").length : 0;
          if (grid && n > 0 && n < 12) grid.style.setProperty("--yt-drag-cols", String(n));
        } catch (_) {
          /* ignore */
        }
        try {
          rz.setPointerCapture(e.pointerId);
        } catch (_) {
          /* ignore */
        }
        resizingNow = true;
        document.documentElement.setAttribute("data-yt-resizing", "");
      });
      rz.addEventListener("pointermove", (e) => {
        if (!drag) return;
        // Drag right -> divider moves right -> video grows, sidebar shrinks.
        pendingW = clampSideWidth(drag.cols, drag.startW - (e.clientX - drag.startX));
        if (!raf) {
          raf = requestAnimationFrame(() => {
            raf = 0;
            if (!drag) return;
            drag.cols.style.setProperty("--yt-side-w", pendingW + "px");
            // Player/YouTube re-layout is deferred to drag end (skeleton mode
            // shows grey blocks while dragging, so no per-frame reflow).
          });
        }
      });
      const endDrag = (e) => {
        if (!drag) return;
        try {
          rz.releasePointerCapture(e.pointerId);
        } catch (_) {
          /* ignore */
        }
        sidePx = clampSideWidth(drag.cols, pendingW || drag.startW);
        const colsEl = drag.cols;
        drag = null;
        resizingNow = false;
        lastUpAt = Date.now();
        document.documentElement.removeAttribute("data-yt-resizing");
        try {
          const rootEl = rz.closest("ytd-watch-flexy") || document;
          const grid = rootEl.querySelector("[data-yt-grid]");
          if (grid) grid.style.removeProperty("--yt-drag-cols");
        } catch (_) {
          /* ignore */
        }
        // Restore real UI and let YouTube's player re-fit the video once.
        try {
          window.dispatchEvent(new Event("resize"));
        } catch (_) {
          /* ignore */
        }
        colsEl.style.setProperty("--yt-side-w", sidePx + "px");
        try {
          localStorage.setItem(RESIZE_KEY, String(sidePx));
        } catch (_) {
          /* ignore */
        }
      };
      rz.addEventListener("pointerup", endDrag);
      rz.addEventListener("pointercancel", endDrag);
      rz.addEventListener("dblclick", () => {
        sidePx = DEFAULT_SIDE;
        try {
          localStorage.removeItem(RESIZE_KEY);
        } catch (_) {
          /* ignore */
        }
        ensureResizer(root);
      });
    }
    // Always sits between #primary and #secondary (YouTube re-renders the
    // columns wrapper on navigation).
    if (rz.previousElementSibling !== primary || rz.nextElementSibling !== secondary) {
      primary.after(rz);
    }
    if (!resizingNow) {
      const w = clampSideWidth(cols, sidePx);
      const want = w + "px";
      if (cols.style.getPropertyValue("--yt-side-w") !== want) {
        cols.style.setProperty("--yt-side-w", want);
      }
    }
  }

  // Hide the related-videos filter chips ("All | From X | Related | For
  // you"). Prefer known tags; fall back to a text scan if YouTube renames
  // them. Hidden elements get data-yt-hide-chips (see content.css).
  function hideChipBar(related) {
    const known = related.querySelectorAll(
      "ytd-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, #chip-bar"
    );
    let found = known.length;
    for (const el of known) el.setAttribute("data-yt-hide-chips", "");
    if (found) return;
    for (const el of related.querySelectorAll("div")) {
      const t = (el.textContent || "").trim();
      if (t.length > 120) continue;
      if (!/For you/.test(t) && !(/All/.test(t) && /Related/.test(t))) continue;
      if (
        el.querySelector(
          "ytd-compact-video-renderer, ytd-lockup-video-renderer, ytd-video-renderer"
        )
      )
        continue;
      el.setAttribute("data-yt-hide-chips", "");
      found++;
    }
    return found;
  }

  // The "3.4K views • 3d ago • #hashtags" bar. Prefer the known selectors
  // (under the video title, or already moved into the description panel by
  // a previous run); fall back to a text scan so the bar is still found if
  // YouTube renames its markup.
  const findMetadataBar = (root) => {
    const known =
      // Current YouTube (2025+): the views/date/hashtags line is a
      // ytd-watch-info-text inside #description-inner (animated rolling
      // numbers for the views counter + a "17y ago" date). It lives next
      // to the description expander, so moving only the expander left it
      // behind inside the emptied (hidden) ytd-watch-metadata wrapper —
      // the bar vanished from the page.
      root.querySelector("ytd-watch-metadata ytd-watch-info-text") ||
      root.querySelector(`#${PANEL_ID} ytd-watch-info-text`) ||
      root.querySelector("ytd-watch-metadata #metadata") ||
      root.querySelector("ytd-watch-metadata .yt-content-metadata-view-model") ||
      root.querySelector(`#${PANEL_ID} #metadata`) ||
      root.querySelector(`#${PANEL_ID} .yt-content-metadata-view-model`);
    if (known) return known;

    const wm = root.querySelector("ytd-watch-metadata");
    if (!wm) return null;
    const viewsRe = /[\d.,]+\s*[KMB]?\s+views/i;
    let best = null;
    let bestLen = 0;
    for (const el of wm.querySelectorAll("div, span")) {
      const text = (el.textContent || "").trim();
      if (!viewsRe.test(text)) continue;
      if (text.length > 160 || text.length <= bestLen) continue;
      // Skip wrappers that also hold the description or action buttons.
      if (
        el.querySelector(
          "#description-inline-expander, ytd-text-inline-expander, button, " +
            "ytd-toggle-button-renderer, #actions, #owner"
        )
      )
        continue;
      best = el;
      bestLen = text.length;
    }
    return best;
  };

  // The direct child of `root` that contains `node` (YouTube sometimes
  // nests sections inside wrappers). Used as a safe insertBefore reference.
  function topLevelContaining(root, node) {
    let el = node;
    while (el && el.parentElement !== root) el = el.parentElement;
    return el;
  }

  // Does an element currently render anything a viewer can see (text, image,
  // video)? Used to collapse empty promo shelves under the player.
  function hasVisibleContent(el) {
    if (el.getBoundingClientRect().height <= 0) return false;
    for (const node of el.querySelectorAll("*")) {
      const cs = getComputedStyle(node);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (
        node.tagName === "IMG" ||
        node.tagName === "VIDEO" ||
        node.tagName === "CANVAS"
      ) {
        const r = node.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) return true;
      }
      if (node.children.length === 0 && (node.textContent || "").trim()) {
        return true;
      }
    }
    if (!el.children.length && (el.textContent || "").trim()) return true;
    return false;
  }

  // --- Stale-render detection & loading placeholder ----------------------
  // During SPA navigation YouTube updates the URL before the watch DOM:
  // ytd-watch-flexy keeps the previous video's video-id attribute, title and
  // description for a while. Building the panel from that showed the
  // previous video's description while loading. Gate on the flexy's
  // video-id and show a loading animation until the DOM matches the URL.
  let currentVideoId = null;

  const getUrlVideoId = () => {
    const v = new URLSearchParams(location.search).get("v");
    if (v) return v;
    // Channel /live URLs carry no ?v=; the watch DOM still has a video-id.
    if (/\/live\/?$/.test(location.pathname)) return "__live__";
    return "";
  };

  function clearPanel(panel) {
    for (const ch of [...panel.children]) ch.remove();
  }

  // Show the loading animation in the panel WITHOUT removing the existing
  // title/description nodes: YouTube's SPA navigation updates those nodes
  // in place (they're polymer-bound). Deleting them permanently broke the
  // metadata after a watch→watch navigation. Instead hide them via CSS
  // (panel[data-yt-loading-panel]) and show a spinner.
  function setPanelLoading(panel) {
    panel.setAttribute("data-yt-loading-panel", "");
    if (!panel.querySelector(".yt-panel-loading") && !panel.children.length) {
      const box = document.createElement("div");
      box.className = "yt-panel-loading";
      const spin = document.createElement("span");
      spin.className = "yt-panel-spinner";
      box.appendChild(spin);
      panel.appendChild(box);
    }
  }

  function hasCommentContent(el) {
    return !!el.querySelector(
      "ytd-comments-header-renderer, ytd-comment-thread-renderer, #sections"
    );
  }

  // YouTube sometimes renders an EMPTY ytd-comments#comments shell while the
  // real comments (header + threads) live in a second ytd-comments inside
  // the engagement-panel tree under #secondary-inner. Moving the empty shell
  // into the sidebar left the comments panel blank after arriving from the
  // homepage. Pick whichever element actually carries the comments, and
  // keep using the one already moved into the sidebar if it has content.
  function pickComments(root, secondary) {
    const all = [...root.querySelectorAll("ytd-comments")];
    if (!all.length) return null;
    const moved = all.filter((c) => c.parentElement === secondary);
    const withContent = all.filter(hasCommentContent);
    return (
      moved.find(hasCommentContent) ||
      withContent[0] ||
      moved.find((c) => c.id === "comments") ||
      moved[0] ||
      all.find((c) => c.id === "comments") ||
      all[0]
    );
  }

  function applyLayout() {
    if (!isWatchPage()) return;
    const root = getWatchRoot();
    if (!root) return;

    const secondary =
      root.querySelector("#secondary") ||
      root.querySelector("ytd-watch-next-secondary-results-renderer")
        ?.parentElement;
    if (!secondary) return;

    // Panel shell created/moved first so it can show a loading placeholder.
    let panel = root.querySelector("#" + PANEL_ID);
    if (!panel) {
      // Drop any stale panel left in a hidden page tree by a previous pass
      // so the id stays unique.
      for (const stray of document.querySelectorAll("#" + PANEL_ID)) {
        if (!root.contains(stray)) stray.remove();
      }
      panel = document.createElement("div");
      panel.id = PANEL_ID;
    }
    if (!secondary.contains(panel)) secondary.prepend(panel);
    secondary.setAttribute(SIDEBAR_FLAG, "");
    ensureLiveChat(root, secondary);
    updateSecondaryFlags(root, secondary);
    ensureResizer(root);

    // Staleness gate: URL video id vs the id in the rendered DOM.
    const urlVid = getUrlVideoId();
    const domVid = root.getAttribute("video-id") || "";
    if (urlVid !== currentVideoId) {
      currentVideoId = urlVid;
      setPanelLoading(panel);
    }
    const domReady = !domVid || domVid === urlVid || urlVid === "__live__";

    const desc = findDescription(root);
    const meta = findMetadataBar(root);
    const title = findTitle(root);
    const owner = findOwner(root);
    const actions = findActions(root);

    if (!domReady || !title || !desc || !owner) {
      // Still loading the new video's metadata: show a loading animation
      // in the sidebar instead of stale/partial content and leave the rest
      // of the page alone for now.
      root.setAttribute("data-yt-loading", "");
      setPanelLoading(panel);
      return;
    }
    root.removeAttribute("data-yt-loading");
    panel.removeAttribute("data-yt-loading-panel");
    for (const ld of [...panel.querySelectorAll(":scope > .yt-panel-loading")]) {
      ld.remove();
    }

    // --- Recommended videos: left-column grid + chip bar, re-applied on
    // every pass (even when the sidebar is already arranged) because
    // YouTube re-renders this area independently of the sidebar.
    const related = findRelated(root);
    if (related) {
      const leftColumn = root.querySelector("#primary");
      if (leftColumn && !leftColumn.contains(related)) {
        leftColumn.appendChild(related);
        related.setAttribute(MOVED_FLAG, "");
      }
      // Flag + restyle whichever element holds the video items, no matter
      // which renderer shape YouTube is using right now.
      buildCards(related);
      hideChipBar(related);
      revealShelfHeaders(related);
      attachShortsPreview(related);
    }
    // Infinite scroll: called on every pass (scroll also triggers one).
    maybeLoadMore(related);

    const comments = pickComments(root, secondary);

    // Runs on every pass (also when the fast path below returns), so the
    // subscribe button collapses to the bell as soon as the user subscribes.
    handleSubscribe(owner);

    // YouTube reserves #below for promo shelves (tickets, shopping, music).
    // With the metadata moved out, an ad-blocked or never-loaded shelf can
    // leave a ~150px blank band between the player and the grid. Collapse
    // every #below child that renders nothing visible; if content appears
    // later, drop the flag again. Kept above the fast-path return so newly
    // added/emptied shelves are still caught on steady-state passes.
    const below =
      root.querySelector("#primary-inner #below") || root.querySelector("#below");
    if (below) {
      for (const block of Array.from(below.children)) {
        if (block.querySelector("ytd-watch-metadata")) continue;
        block.removeAttribute("data-yt-empty-block");
        if (!hasVisibleContent(block)) {
          block.setAttribute("data-yt-empty-block", "");
        }
      }
    }

    const keep = [];
    for (const el of [title, owner, actions, meta, desc]) {
      if (el) keep.push(el);
    }

    const commentsInSidebar = secondary.contains(comments);
    const commentsRef = comments ? topLevelContaining(secondary, comments) : null;
    const panelInSidebar = secondary.contains(panel);

    // Fully arranged (sidebar AND panel contents in order)? Nothing to do.
    if (
      secondary.hasAttribute(SIDEBAR_FLAG) &&
      commentsInSidebar &&
      panelInSidebar &&
      panel.children.length === keep.length &&
      keep.every((el, i) => panel.children[i] === el)
    ) {
      return;
    }

    secondary.setAttribute(SIDEBAR_FLAG, "");

    // 1) Description panel -> top of the sidebar, above the comments.
    if (!panelInSidebar) {
      if (commentsRef) secondary.insertBefore(panel, commentsRef);
      else secondary.prepend(panel);
    } else if (
      commentsRef &&
      (commentsRef.compareDocumentPosition(panel) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    ) {
      // The panel somehow ended up below the comments; put it back on top.
      secondary.insertBefore(panel, commentsRef);
    }

    // 2) Panel contents: title first, then the channel row, action row and
    //    views/date bar (the "always visible" video stuff), and the
    //    description LAST, separated from it — so scrolling the description
    //    never hides the subscribe/like controls. Drop stale copies left
    //    over from a previous video.
    for (const child of Array.from(panel.children)) {
      if (!keep.includes(child)) child.remove();
    }
    if (keep.some((el, i) => panel.children[i] !== el)) {
      for (const el of keep) panel.appendChild(el);
    }
    // The description stays collapsed until the viewer presses "...more"
    // (YouTube's own expander) — no auto-expand here.

    // 3) Comments -> sidebar, below the panel. The sidebar is a fixed
    //    height (content.css), so the comments scroll on their own.
    //    (Skipped until YouTube has rendered the comments section — the
    //    panel above is built regardless, so the page still loads
    //    properly when arriving from the main page.)
    if (comments) {
      // Remove empty ytd-comments shells that were moved into the sidebar
      // earlier (YouTube sometimes creates the content in a second node).
      for (const other of [...secondary.querySelectorAll("ytd-comments")]) {
        if (
          other !== comments &&
          other.parentElement === secondary &&
          !hasCommentContent(other)
        ) {
          other.remove();
        }
      }
    }
    if (comments && !commentsInSidebar) {
      secondary.appendChild(comments);
      // Nudge YouTube's lazy loader so the comments actually fetch
      // now that the section is visible on first paint.
      try {
        window.dispatchEvent(new Event("resize"));
        window.scrollBy(0, 1);
        window.scrollBy(0, -1);
      } catch (_) {
        /* older browsers: ignore */
      }
    }

    // 4) Once YouTube's under-video block (title, description, channel row,
    //    actions, stats) lives in the panel, hide the now-empty
    //    ytd-watch-metadata wrapper. Left visible it reserves a black gap
    //    (200px+) between the player and the grid after a reload.
    const wm =
      root.querySelector("#primary-inner ytd-watch-metadata") ||
      root.querySelector("ytd-watch-metadata");
    // The stats bar and the action row are optional here: some YouTube
    // variants put them elsewhere (findMetadataBar/findActions return null)
    // and requiring them left the emptied wrapper visible as a black band
    // between player and grid. Once title/channel/description all live in
    // the panel, the wrapper holds nothing else worth keeping visible.
    if (
      wm &&
      [title, desc, owner].every((el) => el && panel.contains(el)) &&
      (!actions || panel.contains(actions))
    ) {
      wm.setAttribute("data-yt-emptied", "");
    }
  }

  // --- keep the layout in sync ------------------------------------------

  let scheduled = false;
  function scheduleApply() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      try {
        applyLayout();
      } catch (_) {
        /* a partially-rendered page must never break later passes */
      }
    }, 80);
  }

  // New navigation: immediately replace the current video's panel content
  // with the loading animation, so the previous video's description never
  // lingers while the next page loads.
  window.addEventListener("yt-navigate-start", () => {
    try {
      if (!isWatchPage()) return;
      const root = getWatchRoot();
      if (!root) return;
      const panel = root.querySelector("#" + PANEL_ID);
      if (panel) setPanelLoading(panel);
      root.setAttribute("data-yt-loading", "");
    } catch (_) {
      /* ignore */
    }
  });

  // YouTube fires this after every in-page navigation (e.g. clicking a
  // video from the main page). The new page renders in stages, so apply
  // the layout in a short burst instead of once — plus the debounced
  // observer and the interval below catch anything that lands late.
  window.addEventListener("yt-navigate-finish", () => {
    scheduleApply();
    for (const delay of [0, 250, 600, 1200, 2500, 4000, 6000, 9000]) {
      setTimeout(() => {
        try {
          applyLayout();
        } catch (_) {
          /* ignore */
        }
      }, delay);
    }
    // Self-heal: occasionally the in-page navigation stalls and the watch
    // page renders only the player + header (no title block, no sidebar,
    // no related list — nothing to rearrange, and nothing appears). A full
    // page load renders fine, so if nothing has rendered a few seconds
    // after the navigation, reload once per video (sessionStorage guard
    // prevents any reload loop).
    setTimeout(() => {
      try {
        if (!isWatchPage()) return;
        // On any healthy watch page the first applyLayout pass creates the
        // panel within a few seconds. A watch page with a player but no
        // panel after 7s is the stalled state (nothing ever rendered).
        const root = getWatchRoot();
        if (root && root.querySelector("#" + PANEL_ID)) return;
        if (
          !root ||
          (!root.querySelector("ytd-watch-metadata") &&
            !root.querySelector("#movie_player") &&
            !root.querySelector("#player"))
        )
          return; // not really on a watch page yet; leave alone
        const vid = new URLSearchParams(location.search).get("v");
        const key = "yt-stall-reload-" + vid;
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, "1");
        location.reload();
      } catch (_) {
        /* private mode etc.: never break on this */
      }
    }, 7000);
  });

  // Re-apply whenever YouTube re-renders the page.
  const observer = new MutationObserver(scheduleApply);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  // Scrolling is also a trigger: needed for the infinite-scroll loader
  // (maybeLoadMore fires near the bottom of the page).
  window.addEventListener("scroll", scheduleApply, { passive: true });

  // Safety net: YouTube's own scripts occasionally re-insert nodes.
  setInterval(() => {
    if (isWatchPage()) applyLayout();
  }, 2000);

  applyLayout();
})();