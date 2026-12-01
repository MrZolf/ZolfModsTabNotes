// ==UserScript==
// @name            Zolf Mods Tab Notes
// @description     Notes for tabs and folders: context menu entry, indicator and a note window.
// @include         main
// ==/UserScript==

(() => {
  "use strict";

  if (window.__zolfModsTabNotesLoaded) return;
  window.__zolfModsTabNotesLoaded = true;

  const ROOT = "mod.zolfmods.tab-notes.";
  const LOG = "[ZolfModsTabNotes]";

  // =====================================================================================
  // The text of a note (pure functions, no browser APIs - tested outside the browser).
  //
  // A note is stored as a tiny subset of HTML: <b> <i> <u> <s> <br> and text with &amp; &lt; &gt;.
  // While it is edited it is plain text with markers:
  //     **bold**   *italic*   ++underline++   ~~strikethrough~~   (a backslash escapes a marker)
  // =====================================================================================
  //@@PURE-START
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const unesc = (s) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, "\u00a0")
      .replace(/&amp;/g, "&");
  const hasText = (html) => html.replace(/<[^>]*>/g, "").trim().length > 0;

  // html -> runs: [{ t: "text", b, i, u, s } | { br: true }]
  function parseHtml(html) {
    const runs = [];
    const depth = { b: 0, i: 0, u: 0, s: 0 };
    const re = /<(\/?)(b|i|u|s|br)\s*\/?>|<|[^<]+/gi;
    let m;
    while ((m = re.exec(html))) {
      if (m[2]) {
        const tag = m[2].toLowerCase();
        if (tag === "br") runs.push({ br: true });
        else depth[tag] = Math.max(0, depth[tag] + (m[1] ? -1 : 1));
      } else {
        runs.push({ t: unesc(m[0]), b: depth.b > 0, i: depth.i > 0, u: depth.u > 0, s: depth.s > 0 });
      }
    }
    return runs;
  }

  function runsToHtml(runs) {
    let out = "";
    for (const r of runs) {
      if (r.br) {
        out += "<br>";
        continue;
      }
      if (!r.t) continue;
      let s = esc(r.t);
      if (r.s) s = "<s>" + s + "</s>";
      if (r.u) s = "<u>" + s + "</u>";
      if (r.i) s = "<i>" + s + "</i>";
      if (r.b) s = "<b>" + s + "</b>";
      out += s;
    }
    return out.replace(/(<br>)+$/, "");
  }

  const MARKS = [
    ["**", "b"],
    ["++", "u"],
    ["~~", "s"],
    ["*", "i"],
  ];
  const isSpace = (c) => c === undefined || /\s/.test(c);
  // a marker may open when something that is not a space follows it, and close when something that
  // is not a space precedes it ("2 * 3 * 4" and "C++ and C++" are just text)
  const canOpen = (next) => !isSpace(next);
  const canClose = (prev) => !isSpace(prev);

  function markupToRuns(text) {
    text = text.replace(/\r\n?/g, "\n");
    const toks = [];
    let buf = "";
    const flush = () => {
      if (buf) {
        toks.push({ lit: buf });
        buf = "";
      }
    };
    for (let i = 0; i < text.length; ) {
      const c = text[i];
      if (c === "\\" && i + 1 < text.length && "\\*+~".includes(text[i + 1])) {
        buf += text[i + 1];
        i += 2;
        continue;
      }
      if (c === "\n") {
        flush();
        toks.push({ br: true });
        i++;
        continue;
      }
      const mk = MARKS.find(([m]) => text.startsWith(m, i));
      if (mk) {
        flush();
        toks.push({ mark: mk[0], key: mk[1], prev: text[i - 1], next: text[i + mk[0].length] });
        i += mk[0].length;
        continue;
      }
      buf += c;
      i++;
    }
    flush();

    // pair the markers; a marker without a partner is just text
    const open = {};
    const partner = new Set();
    toks.forEach((t, idx) => {
      if (!t.mark) return;
      const o = open[t.key];
      if (o !== undefined && canClose(t.prev)) {
        partner.add(o);
        partner.add(idx);
        open[t.key] = undefined;
      } else if (o === undefined && canOpen(t.next)) {
        open[t.key] = idx;
      }
    });

    const fmt = { b: false, i: false, u: false, s: false };
    const runs = [];
    const push = (s) => {
      const last = runs[runs.length - 1];
      if (last && !last.br && last.b === fmt.b && last.i === fmt.i && last.u === fmt.u && last.s === fmt.s) {
        last.t += s;
      } else {
        runs.push({ t: s, b: fmt.b, i: fmt.i, u: fmt.u, s: fmt.s });
      }
    };
    toks.forEach((t, idx) => {
      if (t.lit !== undefined) push(t.lit);
      else if (t.br) runs.push({ br: true });
      else if (partner.has(idx)) fmt[t.key] = !fmt[t.key];
      else push(t.mark);
    });
    return runs;
  }

  // ---- runs -> markup ----
  const FLAGS = ["b", "i", "u", "s"];

  // one cell per character; spaces stay outside the markers (every formatted stretch is trimmed)
  function toCells(runs) {
    const cells = [];
    for (const r of runs) {
      if (r.br) {
        cells.push({ br: true });
        continue;
      }
      for (const c of r.t || "") cells.push({ c, b: !!r.b, i: !!r.i, u: !!r.u, s: !!r.s });
    }
    for (const k of FLAGS) {
      let start = -1;
      for (let n = 0; n <= cells.length; n++) {
        const on = n < cells.length && !cells[n].br && cells[n][k];
        if (on && start < 0) start = n;
        if (!on && start >= 0) {
          let a = start;
          let z = n - 1;
          while (a <= z && /\s/.test(cells[a].c)) cells[a++][k] = false;
          while (z >= a && /\s/.test(cells[z].c)) cells[z--][k] = false;
          start = -1;
        }
      }
    }
    return cells;
  }

  function cellsToRuns(cells) {
    const runs = [];
    for (const cell of cells) {
      if (cell.br) {
        runs.push({ br: true });
        continue;
      }
      const last = runs[runs.length - 1];
      if (last && !last.br && last.b === cell.b && last.i === cell.i && last.u === cell.u && last.s === cell.s) {
        last.t += cell.c;
      } else {
        runs.push({ t: cell.c, b: cell.b, i: cell.i, u: cell.u, s: cell.s });
      }
    }
    return runs;
  }

  const canonicalRuns = (runs) => cellsToRuns(toCells(runs));

  // The markers are written where the formatting changes: first what ends, then what starts.
  // A marker character in the text gets a backslash where it could be mistaken for a marker
  // (escapeAll: everywhere - the safe fallback).
  function emitMarkup(cells, escapeAll) {
    const MARKERS = [["b", "**"], ["i", "*"], ["u", "++"], ["s", "~~"]];
    const cur = { b: false, i: false, u: false, s: false };
    const none = { b: false, i: false, u: false, s: false };
    let out = "";
    for (let idx = 0; idx <= cells.length; idx++) {
      const cell = cells[idx]; // undefined after the last one: close everything
      const f = !cell || cell.br ? none : cell;
      for (const [k, m] of MARKERS) {
        if (cur[k] && !f[k]) {
          out += m;
          cur[k] = false;
        }
      }
      for (const [k, m] of MARKERS) {
        if (!cur[k] && f[k]) {
          out += m;
          cur[k] = true;
        }
      }
      if (!cell) break;
      if (cell.br) {
        out += "\n";
        continue;
      }
      const c = cell.c;
      if (c === "\\") {
        out += "\\\\";
      } else if (c === "*" || c === "+" || c === "~") {
        const prev = cells[idx - 1];
        const next = cells[idx + 1];
        const text = (x) => x && !x.br;
        const edge = (x) => !text(x) || FLAGS.some((k) => x[k] !== cell[k]);
        const risky =
          escapeAll ||
          edge(prev) ||
          edge(next) ||
          prev.c === c ||
          next.c === c ||
          (c === "*" && (!isSpace(prev.c) || !isSpace(next.c)));
        out += risky ? "\\" + c : c;
      } else {
        out += c;
      }
    }
    return out;
  }

  // The result is checked: it must read back as exactly the same text and formatting.
  function runsToMarkup(runs) {
    const cells = toCells(runs);
    const want = JSON.stringify(cellsToRuns(cells));
    let out = emitMarkup(cells, false);
    if (JSON.stringify(canonicalRuns(markupToRuns(out))) !== want) out = emitMarkup(cells, true);
    return out;
  }

  const htmlToMarkup = (html) => runsToMarkup(parseHtml(html));
  const markupToHtml = (text) => runsToHtml(markupToRuns(text));
  const plainText = (html) => parseHtml(html).map((r) => (r.br ? "\n" : r.t)).join("");
  //@@PURE-END

  // =====================================================================================
  // Notes
  //
  // Where they live
  //  - tabs:    in the tab's session data (SessionStore custom value, so a note comes back with
  //             "Restore closed tab") AND in the notes file;
  //  - folders: in the notes file only.
  // The notes file is <profile>/zolfmods-tab-notes.json, keyed by the tab id ("folder:<id>" for
  // folders): it is what survives restarts for pinned tabs, Essentials and folders, which Zen
  // rebuilds on its own. Nothing is ever deleted from it automatically.
  // =====================================================================================
  const TabNotes = (() => {
    const PREF_INDICATOR = ROOT + "indicator";
    const KEY = "ztn-note";
    const LEGACY_KEY = "rzt-note"; // saved by the old RandomZenTweaks mod
    const HTML_PREFIX = "rzt:html:"; // unchanged on purpose: keeps older notes readable
    const XHTML = "http://www.w3.org/1999/xhtml";
    const STORE_FILE = PathUtils.join(PathUtils.profileDir, "zolfmods-tab-notes.json");
    const LEGACY_STORE_FILE = PathUtils.join(PathUtils.profileDir, "randomzentweaks-notes.json");
    const Z_BASE = 2147483000;
    const SS =
      typeof SessionStore !== "undefined"
        ? SessionStore
        : ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs").SessionStore;

    const FORMATS = [
      ["bold", "B", "Bold (Ctrl+B)", "**"],
      ["italic", "I", "Italic (Ctrl+I)", "*"],
      ["underline", "U", "Underline (Ctrl+U)", "++"],
      ["strike", "S", "Strikethrough", "~~"],
    ];

    const windows = new Set(); // every visible note window
    let transient = null; // the hover / edit window that is not detached yet
    let zTop = Z_BASE;
    let scrim = null;
    let shield = null;
    let showTimer = 0;
    let hideTimer = 0;
    let scrimTimer = 0;
    let folderTimer = 0;
    let overIndicator = false;
    let lastPointerTarget = null;
    let sidebarHeld = false;
    let pendingOpenUntil = 0; // a window is about to open (menu entry clicked): hold the sidebar already
    let weSetHover = false; // we added zen-has-hover ourselves and must take it back
    let settleAt = 0; // when to check that the sidebar really went back to Zen's hands
    let lastPeekHover = 0; // last time the pointer was on a peeking note or its indicator
    const menuItems = {};

    // the notes file
    let store = {}; // key -> { t: stored value, u: updated }
    let storeReady = false; // the file has been read
    let storeDirty = false; // something changed before it was read
    let writeBlocked = false; // the file could not be read: never overwrite it
    let backedUp = false;
    let flushTimer = 0;
    let writePending = false;

    const h = (tag, cls, text) => {
      const el = document.createElementNS(XHTML, tag);
      if (cls) el.className = cls;
      if (text) el.textContent = text;
      return el;
    };

    // ---- subjects: a tab or a Zen folder ----
    // Zen keeps the tabs of every space in the page, but gBrowser.tabs only lists the current space.
    const allTabs = () => Array.from(document.querySelectorAll("tab"));
    const allFolders = () => Array.from(document.querySelectorAll("zen-folder"));
    const isFolder = (s) => s.localName === "zen-folder";
    const keyOf = (s) => (isFolder(s) ? (s.id ? "folder:" + s.id : "") : s.id || "");
    const labelOf = (s) => (isFolder(s) ? s.label || s.getAttribute("label") : s.label) || "";
    const folderFrom = (node) => (node && node.closest ? node.closest("zen-folder") : null);

    const rawToHtml = (raw) =>
      raw.startsWith(HTML_PREFIX) ? raw.slice(HTML_PREFIX.length) : esc(raw).replace(/\r?\n/g, "<br>");

    function renderRuns(target, runs) {
      for (const r of runs) {
        if (r.br) {
          target.appendChild(document.createElementNS(XHTML, "br"));
          continue;
        }
        let node = document.createTextNode(r.t);
        for (const [flag, tag] of [["s", "s"], ["u", "u"], ["i", "i"], ["b", "b"]]) {
          if (r[flag]) {
            const el = document.createElementNS(XHTML, tag);
            el.appendChild(node);
            node = el;
          }
        }
        target.appendChild(node);
      }
    }

    // ---- the notes file ----
    async function loadStore() {
      let loaded = null;
      let migrated = false;
      try {
        const data = await IOUtils.readJSON(STORE_FILE);
        if (data && typeof data.notes === "object" && data.notes) {
          loaded = data.notes;
        } else {
          writeBlocked = true;
          console.error(LOG, "the notes file has an unexpected format - it will not be overwritten");
        }
      } catch (e) {
        if (e && e.name === "NotFoundError") {
          // no file yet: import the notes of the old RandomZenTweaks mod, if there are any
          try {
            const legacy = await IOUtils.readJSON(LEGACY_STORE_FILE);
            if (legacy && typeof legacy.notes === "object" && legacy.notes) {
              loaded = legacy.notes;
              migrated = true;
            }
          } catch (e2) {}
        } else {
          writeBlocked = true;
          console.error(LOG, "could not read the notes file - saving to it is switched off", e);
        }
      }

      const early = store; // whatever was noticed in the tabs while the file was being read
      store = loaded || {};
      for (const [k, v] of Object.entries(early)) if (!(k in store)) store[k] = v;
      storeReady = true;
      if (writeBlocked) toast("The notes file could not be read - see the Browser Console");
      else if (migrated || storeDirty) flushStore();
      refreshAll();
    }

    function flushStore() {
      if (!storeReady) {
        storeDirty = true;
        return;
      }
      if (writeBlocked) return;
      writePending = true;
      clearTimeout(flushTimer);
      flushTimer = setTimeout(writeStore, 300);
    }

    async function writeStore() {
      clearTimeout(flushTimer);
      writePending = false;
      try {
        if (!backedUp) {
          backedUp = true; // once per session: keep the file as it was before the first write
          try {
            await IOUtils.copy(STORE_FILE, STORE_FILE + ".bak");
          } catch (e) {}
        }
        await IOUtils.writeJSON(STORE_FILE, { version: 2, notes: store }, { tmpPath: STORE_FILE + ".tmp" });
      } catch (e) {
        console.error(LOG, "could not write the notes file", e);
      }
    }

    // keys of everything that exists right now (in every space)
    function liveKeys() {
      const live = new Set();
      for (const t of allTabs()) if (t.id) live.add(t.id);
      for (const f of allFolders()) if (f.id) live.add("folder:" + f.id);
      return live;
    }

    // on request: everything the file keeps for tabs / folders that do not exist
    function cleanupLeftovers() {
      const live = liveKeys();
      let removed = 0;
      for (const k of Object.keys(store)) {
        if (!live.has(k)) {
          delete store[k];
          removed++;
        }
      }
      if (removed) flushStore();
      return removed;
    }

    function getRaw(s) {
      let value = "";
      if (!isFolder(s)) {
        try {
          value = SS.getCustomTabValue(s, KEY) || SS.getCustomTabValue(s, LEGACY_KEY) || "";
        } catch (e) {}
      }
      if (!value) {
        const k = keyOf(s);
        if (k && store[k]) value = store[k].t || "";
      }
      return value;
    }

    const getHtml = (s) => {
      const raw = getRaw(s);
      return raw ? rawToHtml(raw) : "";
    };
    const hasNote = (s) => hasText(getHtml(s));

    function saveNote(s, html) {
      const has = hasText(html);
      const raw = HTML_PREFIX + html;
      if (!isFolder(s)) {
        try {
          if (has) {
            SS.setCustomTabValue(s, KEY, raw);
          } else {
            SS.deleteCustomTabValue(s, KEY);
            SS.deleteCustomTabValue(s, LEGACY_KEY);
          }
        } catch (e) {
          console.error(LOG, "could not save note to the session", e);
        }
      }
      const k = keyOf(s);
      if (k) {
        if (has) store[k] = { t: raw, u: Date.now() };
        else delete store[k];
        flushStore();
      }
      refresh(s);
    }

    // ---- indicator on a tab / folder ----
    const indicatorMode = () =>
      Services.prefs.getStringPref(PREF_INDICATOR, "") === "icon" ? "icon" : "ribbon";

    // Folder rows. Zen draws the folder icon on its own (an absolutely positioned
    // .tab-group-folder-icon) and keeps the name clear of it with `padding: 0 0 0 32px !important`
    // on the label. The note icon is therefore ALSO absolutely positioned - right behind the folder
    // icon - and the label gets 32px more padding (see chrome.css) to make room for it:
    // [folder icon][note icon][name]. Only the folder icon's position is measured, and it is
    // measured again all the time, so a changed row (hover, collapse, rename...) cannot go stale.
    function alignFolderIndicator(ind) {
      const container = ind.parentElement;
      const icon = container && container.querySelector(".tab-group-folder-icon");
      if (!icon) return;
      const c = container.getBoundingClientRect();
      const i = icon.getBoundingClientRect();
      if (!c.width || !i.width) return; // not laid out (hidden sidebar / other space)
      const left = Math.round(i.right - c.left + 6) + "px";
      if (ind.style.left !== left) ind.style.left = left;
    }

    function alignAllFolderIndicators() {
      for (const f of allFolders()) {
        const ind = f._ztnIndicator;
        if (ind && ind.isConnected && ind.classList.contains("ztn-note-folder-icon")) alignFolderIndicator(ind);
      }
    }

    function dropIndicator(s) {
      if (s._ztnIndicator) s._ztnIndicator.remove();
      s._ztnIndicator = null;
    }

    function createIndicator(s, mode, essential) {
      const folder = isFolder(s);
      const container = folder
        ? s.querySelector(".tab-group-label-container") || s
        : s.querySelector(".tab-content");
      if (!container) return null;

      const ind = h(
        "div",
        "ztn-note-indicator " + (mode === "icon" ? "ztn-note-icon" : "ztn-note-ribbon") + (folder ? " ztn-note-folder" : "")
      );
      ind.addEventListener("mouseenter", () => {
        overIndicator = true; // keeps tooltips, previews and the folder search popup from showing
        hideHoverPopups();
        lastPeekHover = Date.now();
        scheduleShow(s);
      });
      ind.addEventListener("mouseleave", () => {
        overIndicator = false;
        scheduleHide(180);
      });
      ind.addEventListener("mousedown", (e) => e.stopPropagation());
      ind.addEventListener("click", (e) => {
        e.stopPropagation();
        openWindow(s, "edit", ind);
      });

      if (mode === "icon" && !essential && !folder) {
        // regular tabs: right next to the mute button
        ind.classList.add("ztn-note-inline");
        const ref = container.querySelector(".tab-audio-button") || container.querySelector(".tab-icon-stack");
        if (ref) ref.after(ind);
        else container.appendChild(ind);
      } else {
        if (folder && mode === "icon") ind.classList.add("ztn-note-folder-icon");
        container.appendChild(ind);
        if (folder && mode === "icon") alignFolderIndicator(ind);
      }
      return ind;
    }

    function refresh(s) {
      if (!s || s.closing) return;
      let ind = s._ztnIndicator;
      const raw = getRaw(s);

      if (!raw || !hasText(rawToHtml(raw))) {
        s.removeAttribute("ztn-note");
        s.removeAttribute("ztn-note-icon");
        dropIndicator(s);
        return;
      }

      s.setAttribute("ztn-note", "true");

      if (!isFolder(s)) {
        // keep the session copy in sync when the note came from the file
        try {
          if (!SS.getCustomTabValue(s, KEY)) SS.setCustomTabValue(s, KEY, raw);
        } catch (e) {}
      }
      // ... and the file in sync with what the tab / folder really shows
      const k = keyOf(s);
      if (k) {
        const entry = store[k];
        if (!entry || entry.t !== raw) {
          store[k] = { t: raw, u: (entry && entry.u) || Date.now() };
          flushStore();
        }
      }

      const mode = indicatorMode();
      if (isFolder(s)) s.toggleAttribute("ztn-note-icon", mode === "icon");
      const essential = !isFolder(s) && s.hasAttribute("zen-essential");
      const kind = mode + (essential ? "-essential" : isFolder(s) ? "-folder" : "-regular");
      if (ind && ind.isConnected && ind.dataset.ztnKind === kind) return;

      dropIndicator(s);
      ind = createIndicator(s, mode, essential);
      if (!ind) return;
      ind.dataset.ztnKind = kind;
      s._ztnIndicator = ind;
    }

    function refreshAll() {
      for (const tab of allTabs()) refresh(tab);
      for (const f of allFolders()) refresh(f);
    }

    // ---- keeping Zen's compact sidebar open while a (not yet detached) note window is used ----
    // Zen's compact mode only looks at attributes on #navigator-toolbox: has-popup-menu keeps
    // the sidebar open, zen-has-hover is what the pointer normally sets.
    const toolbox = () => document.getElementById("navigator-toolbox");
    const compactMode = () => document.documentElement.getAttribute("zen-compact-mode") === "true";
    const holdWanted = () => !!transient || Date.now() < pendingOpenUntil;

    function holdSidebar() {
      const tb = toolbox();
      if (!tb) return;
      sidebarHeld = true;
      tb.setAttribute("has-popup-menu", "true");
    }

    // Gives the sidebar back to Zen. Nothing of ours may stay on the toolbox afterwards: a leftover
    // attribute (that Zen's own pointer logic does not know about) keeps the sidebar open for good.
    function releaseSidebar() {
      sidebarHeld = false;
      const tb = toolbox();
      if (!tb) return;
      const keep = Services.prefs.getIntPref("zen.view.compact.sidebar-keep-hover.duration", 150);
      settleAt = Date.now() + keep + 400;
      try {
        if (tb.matches(":hover")) {
          // the pointer is on the sidebar: make sure it stays open, and take our flag back when it leaves
          if (!tb.hasAttribute("zen-has-hover")) {
            tb.setAttribute("zen-has-hover", "true");
            weSetHover = true;
            tb.addEventListener(
              "mouseleave",
              () => {
                setTimeout(() => {
                  if (weSetHover && !tb.matches(":hover")) tb.removeAttribute("zen-has-hover");
                  weSetHover = false;
                }, 300);
              },
              { once: true }
            );
          }
        } else {
          window.gZenCompactModeManager?.flashElement?.(tb, keep, "has-hover" + tb.id, "zen-has-hover");
        }
      } catch (e) {
        console.error(LOG, "could not hand the sidebar back", e);
      }
      tb.removeAttribute("has-popup-menu");
    }

    // Some time after the hand-back: if nothing holds the sidebar any more (no note window, the
    // pointer is elsewhere, no popup is open) then none of the attributes that keep it visible
    // may still be there. Whatever is left over is stale and would keep it open for good.
    function popupOpen() {
      for (const p of document.querySelectorAll("panel, menupopup, tooltip")) {
        if (p.state === "open" || p.state === "showing") return true;
      }
      return false;
    }

    function settleSidebar() {
      const tb = toolbox();
      if (!tb || sidebarHeld || holdWanted() || !compactMode()) return;
      if (tb.matches(":hover") || popupOpen() || window.gURLBar?.focused) return;
      for (const attr of ["zen-has-hover", "zen-has-implicit-hover", "has-popup-menu"]) {
        tb.removeAttribute(attr);
      }
    }

    function updateHold() {
      const need = holdWanted() && compactMode();
      if (need && !sidebarHeld) holdSidebar();
      else if (!need && sidebarHeld) releaseSidebar();
    }

    // ---- layers: scrim (swallows the closing click) and shield (keeps a drag alive over the page) ----
    function ensureLayers() {
      if (scrim) return;

      scrim = h("div", "ztn-note-scrim");
      scrim.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (transient) closeWindow(transient, true, "click outside the note (scrim)");
      });
      for (const type of ["mouseup", "click", "dblclick", "auxclick", "contextmenu"]) {
        scrim.addEventListener(type, (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (type === "click" || type === "auxclick" || type === "contextmenu") releaseScrim();
        });
      }

      shield = h("div", "ztn-note-shield");

      document.documentElement.append(scrim, shield);
    }

    function activateScrim() {
      clearTimeout(scrimTimer);
      scrim?.setAttribute("active", "");
    }
    function releaseScrim() {
      clearTimeout(scrimTimer);
      scrim?.removeAttribute("active");
    }
    function releaseScrimSoon() {
      clearTimeout(scrimTimer);
      scrimTimer = setTimeout(releaseScrim, 350);
    }

    // ---- the note windows ----
    // A window shows the note as formatted text; clicking it (or opening it with "Add Note...")
    // turns it into a plain text field with the markers, saved automatically while you type.
    function scheduleSave(w) {
      clearTimeout(w.saveTimer);
      w.saveTimer = setTimeout(() => commit(w), 250);
    }

    function commit(w) {
      clearTimeout(w.saveTimer);
      if (!w.editing) return;
      const html = markupToHtml(w.text.value);
      w.html = html;
      if (html === w.lastSaved) return;
      w.lastSaved = html;
      saveNote(w.subject, html);
    }

    function renderView(w) {
      w.view.replaceChildren();
      renderRuns(w.view, parseHtml(w.html));
      w.view.dataset.empty = hasText(w.html) ? "false" : "true";
    }

    function autosize(w) {
      w.text.style.height = "auto";
      w.text.style.height = w.text.scrollHeight + 2 + "px"; // the CSS max-height does the clamping
    }

    function showEditor(w, on) {
      if (on === w.editing) return;
      if (!on) commit(w); // reads the field while it still counts as "editing"
      w.editing = on;
      w.el.dataset.editing = on ? "true" : "false";
      for (const b of Object.values(w.fmt)) b.disabled = !on;
      if (on) {
        w.text.value = htmlToMarkup(w.html);
        autosize(w);
      } else {
        renderView(w);
      }
    }

    function beginEdit(w) {
      if (!windows.has(w)) return;
      if (w.mode === "peek") setMode(w, "edit");
      showEditor(w, true);
      w.text.focus();
      const end = w.text.value.length;
      w.text.setSelectionRange(end, end);
      w.text.scrollTop = w.text.scrollHeight;
    }

    // wrap (or unwrap) the selection in a marker; nothing selected: an empty pair, caret inside
    function toggleMarker(ta, m) {
      const v = ta.value;
      let s = ta.selectionStart;
      let e = ta.selectionEnd;
      if (s === e) {
        ta.setRangeText(m + m, s, e, "end");
        ta.setSelectionRange(s + m.length, s + m.length);
        return;
      }
      while (s < e && /\s/.test(v[s])) s++; // spaces stay outside the markers
      while (e > s && /\s/.test(v[e - 1])) e--;
      if (s === e) return;
      const L = m.length;
      let wrapped = s >= L && v.slice(s - L, s) === m && v.slice(e, e + L) === m;
      if (m === "*") {
        // italic is there when an ODD number of stars touches the selection on both sides
        // (** is bold, *** is bold + italic)
        let before = 0;
        let after = 0;
        while (v[s - 1 - before] === "*") before++;
        while (v[e + after] === "*") after++;
        wrapped = before % 2 === 1 && after % 2 === 1;
      }
      if (wrapped) {
        ta.setRangeText("", e, e + L, "preserve");
        ta.setRangeText("", s - L, s, "preserve");
        ta.setSelectionRange(s - L, e - L);
      } else {
        ta.setRangeText(m + v.slice(s, e) + m, s, e, "preserve");
        ta.setSelectionRange(s + L, e + L);
      }
    }

    function onTyped(w) {
      autosize(w);
      clampVertical(w);
      scheduleSave(w);
    }

    function bringToFront(w) {
      zTop = Math.min(zTop + 1, 2147483640);
      w.el.style.zIndex = String(zTop);
    }

    function setMode(w, mode) {
      w.mode = mode;
      w.el.dataset.mode = mode;
      if (mode === "edit") activateScrim();
      updateHold();
    }

    function clampToViewport(w) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const r = w.el.getBoundingClientRect();
      const left = Math.min(Math.max(0, r.left), Math.max(0, vw - r.width));
      const top = Math.min(Math.max(0, r.top), Math.max(0, vh - 40));
      w.el.style.left = left + "px";
      w.el.style.top = top + "px";
    }

    // The window is placed ONCE when it opens (next to the indicator / tab), never again while
    // it is used: with an expand-on-hover sidebar the tab moves as soon as the sidebar collapses.
    function placeNear(w, anchor) {
      const r = anchor.getBoundingClientRect();
      const cw = w.el.offsetWidth || 300;
      const ch = w.el.offsetHeight || 120;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = r.right + 10;
      if (left + cw > vw - 8) left = Math.max(8, r.left - cw - 10);
      const top = Math.min(Math.max(8, r.top - 4), Math.max(8, vh - ch - 8));
      w.el.style.left = left + "px";
      w.el.style.top = top + "px";
    }

    function clampVertical(w) {
      const r = w.el.getBoundingClientRect();
      const vh = window.innerHeight;
      if (r.bottom > vh - 8) w.el.style.top = Math.max(8, vh - 8 - r.height) + "px";
    }

    // grabbing the title bar detaches the window: it stops following the sidebar logic,
    // gets a close button, and any number of such windows can stay on the screen
    function makeFloating(w) {
      if (w.mode === "float") return;
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      if (transient === w) transient = null;
      setMode(w, "float");
      releaseScrim();
      updateHold();
    }

    function startDrag(w, e) {
      e.preventDefault(); // keeps the focus (and the selection) where it was
      const r = w.el.getBoundingClientRect();
      const sx = e.clientX;
      const sy = e.clientY;
      const dx = sx - r.left;
      const dy = sy - r.top;
      let moved = false;

      const onMove = (ev) => {
        if (!moved) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
          moved = true;
          makeFloating(w);
          bringToFront(w);
          shield.setAttribute("active", "");
        }
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.min(Math.max(0, ev.clientX - dx), Math.max(0, vw - w.el.offsetWidth));
        const top = Math.min(Math.max(0, ev.clientY - dy), Math.max(0, vh - 40));
        w.el.style.left = left + "px";
        w.el.style.top = top + "px";
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("mouseup", onUp, true);
        shield.removeAttribute("active");
      };
      window.addEventListener("mousemove", onMove, true);
      window.addEventListener("mouseup", onUp, true);
    }

    function buildWindow(subject) {
      const w = { subject, mode: null, editing: false, html: "", lastSaved: "", saveTimer: 0, openedAt: 0, fmt: {} };
      w.el = h("div", "ztn-note-card");
      w.el.dataset.editing = "false";

      const head = h("div", "ztn-note-head");
      w.title = h("span", "ztn-note-title");

      const bar = h("div", "ztn-note-fmt");
      bar.addEventListener("mousedown", (e) => e.preventDefault()); // keep the focus and the selection
      for (const [id, glyph, title, marker] of FORMATS) {
        const b = h("button", "ztn-note-fmt-btn ztn-fmt-" + id, glyph);
        b.setAttribute("title", title);
        b.disabled = true;
        b.addEventListener("click", () => {
          if (!w.editing) return;
          w.text.focus();
          toggleMarker(w.text, marker);
          onTyped(w);
        });
        w.fmt[id] = b;
        bar.append(b);
      }

      const closeBtn = h("button", "ztn-note-close", "×");
      closeBtn.setAttribute("title", "Close");
      closeBtn.addEventListener("click", () => closeWindow(w, true, "close button"));

      head.append(h("span", "ztn-note-label", "Note"), w.title, bar, closeBtn);
      head.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || e.target.closest(".ztn-note-fmt, .ztn-note-close")) return;
        startDrag(w, e);
      });

      w.view = h("div", "ztn-note-view");
      w.view.setAttribute("data-placeholder", "Write a note…");
      w.view.addEventListener("click", () => beginEdit(w));

      w.text = h("textarea", "ztn-note-text");
      w.text.setAttribute("placeholder", "Write a note…");
      w.text.setAttribute("spellcheck", "false");

      w.el.append(head, w.view, w.text);

      w.el.addEventListener("mouseenter", () => {
        lastPeekHover = Date.now();
        if (transient === w) clearTimeout(hideTimer);
      });
      w.el.addEventListener("mouseleave", () => {
        if (w.mode === "peek") scheduleHide(90);
      });
      w.el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        bringToFront(w);
      });

      w.text.addEventListener("input", () => onTyped(w));
      w.text.addEventListener("focus", () => {
        if (w.mode === "peek") setMode(w, "edit");
      });
      w.text.addEventListener("blur", (e) => {
        if (!w.editing || !w.el.hasAttribute("open")) return;
        if (e.relatedTarget && w.el.contains(e.relatedTarget)) return; // a button of this window

        if (w.mode === "float") {
          // detached windows stay open: back to the formatted text
          if (document.hasFocus()) showEditor(w, false);
          return;
        }
        if (w.mode !== "edit") return;

        const justOpened = Date.now() - w.openedAt < 500;
        if (!e.relatedTarget || justOpened) {
          // The focus went "nowhere" (a closing menu, another process...). That is not the user
          // leaving the note - a click outside is caught by the scrim - so take the focus back,
          // unless the whole window was deactivated.
          if (justOpened || document.hasFocus()) {
            setTimeout(() => {
              if (windows.has(w) && w.mode === "edit" && w.el.hasAttribute("open")) w.text.focus();
            }, 0);
          }
          return;
        }
        closeWindow(w, true, "focus moved to another element");
      });
      w.text.addEventListener("keydown", (e) => {
        // Only keys that mean something to the note itself are taken here; everything else is left to
        // the text field.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeWindow(w, true, "Escape");
        } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          closeWindow(w, true, "Enter"); // Enter closes, Shift+Enter = new line
        } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
          const marker = { b: "**", i: "*", u: "++" }[e.key.toLowerCase()];
          if (marker) {
            e.preventDefault();
            e.stopPropagation();
            toggleMarker(w.text, marker);
            onTyped(w);
          }
        }
      });

      return w;
    }

    const findFloating = (subject) => {
      for (const w of windows) if (w.mode === "float" && w.subject === subject) return w;
      return null;
    };

    function openWindow(subject, mode, anchor) {
      if (!subject) return;
      clearTimeout(showTimer);
      clearTimeout(hideTimer);

      const floating = findFloating(subject);
      if (floating) {
        bringToFront(floating);
        if (mode === "edit") beginEdit(floating);
        return;
      }
      if (transient && transient.subject === subject) {
        if (mode === "edit" && transient.mode !== "edit") beginEdit(transient);
        return;
      }
      if (transient) closeWindow(transient, true, "another note window was opened");

      ensureLayers();
      const w = buildWindow(subject);
      windows.add(w);
      transient = w;
      document.documentElement.appendChild(w.el);

      w.html = getHtml(subject);
      w.lastSaved = markupToHtml(htmlToMarkup(w.html)); // what an untouched field would give
      renderView(w);
      w.title.textContent = labelOf(subject);
      w.openedAt = Date.now();
      bringToFront(w);
      placeNear(w, anchor || subject);
      w.el.setAttribute("open", "");
      setMode(w, mode === "edit" ? "edit" : "peek");
      if (mode === "edit") beginEdit(w);
    }

    function closeWindow(w, save, reason) {
      if (!windows.has(w)) return;
      // always logged (Browser Console, level "Debug"): when a window closes by itself this says why
      console.debug(LOG, "closing a note window:", reason || "unspecified", reason ? "" : new Error().stack);
      clearTimeout(w.saveTimer);
      if (save) {
        try {
          commit(w);
        } catch (e) {
          console.error(LOG, "could not save the note", e);
        }
      }
      windows.delete(w);

      const wasEditing = w.mode === "edit";
      if (transient === w) {
        transient = null;
        clearTimeout(showTimer);
        clearTimeout(hideTimer);
      }
      w.el.removeAttribute("open");
      if (document.activeElement === w.text) w.text.blur();
      w.mode = null;
      setTimeout(() => w.el.remove(), 220);

      if (wasEditing) releaseScrimSoon(); // keep swallowing the click that closed the window
      updateHold();
    }

    function closeWindowsOf(subject, save, reason) {
      for (const w of [...windows]) if (w.subject === subject) closeWindow(w, save, reason);
    }

    function scheduleShow(subject) {
      clearTimeout(hideTimer);
      clearTimeout(showTimer);
      showTimer = setTimeout(() => openWindow(subject, "peek", subject._ztnIndicator), 140);
    }

    function scheduleHide(delay) {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (transient && transient.mode === "peek") closeWindow(transient, true, "the pointer left the note");
      }, delay);
    }

    function deleteNote(subject) {
      closeWindowsOf(subject, false, "note deleted");
      saveNote(subject, "");
    }

    // ---- hover popups (tab tooltip / preview, Zen's folder search) ----
    // only the two context menus below may open while the pointer is on an indicator
    const ALLOWED_POPUPS = new Set(["tabContextMenu", "zenFolderActions"]);

    function hideHoverPopups() {
      try {
        document.getElementById("tab-preview-panel")?.hidePopup();
        for (const p of document.querySelectorAll("panel, menupopup")) {
          if (p.state === "open" && !ALLOWED_POPUPS.has(p.id) && p.id !== "tab-preview-panel") {
            if (p.closest?.("zen-folder") || /folder|search|preview/i.test(p.id || "")) p.hidePopup();
          }
        }
      } catch (e) {}
    }

    // ---- context menus: "Add Note..." / "Delete Note..." for tabs and folders ----
    function ensureMenuItem(kind, popup, anchorSelector) {
      let mi = menuItems[kind];
      if (!mi) {
        mi = document.createXULElement("menuitem");
        mi.id = "context_ztn-note-" + kind;
        mi.setAttribute("label", "Add Note...");
        mi.addEventListener("command", () => {
          const s = mi._ztnSubject;
          if (!s) return;
          if (hasNote(s)) {
            deleteNote(s);
          } else {
            // hold the sidebar from now on: it is the closing menu that would let it slide away
            pendingOpenUntil = Date.now() + 1500;
            updateHold();
            setTimeout(() => openWindow(s, "edit", s), 80);
          }
        });
        menuItems[kind] = mi;
      }
      if (!mi.isConnected || mi.parentNode !== popup) {
        const anchor = anchorSelector ? popup.querySelector(anchorSelector) : null;
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(mi, anchor);
        else popup.insertBefore(mi, popup.firstElementChild);
      }
      return mi;
    }

    // Runs ON the popup (target phase), i.e. after the browser's own onpopupshowing handler has
    // filled in TabContextMenu.contextTab - a document-level capture listener would see it too early.
    function updateMenu(popup) {
      let subject = null;
      let mi = null;
      if (popup.id === "tabContextMenu") {
        mi = ensureMenuItem(
          "tab",
          popup,
          '#context_zen-edit-tab-title, [data-l10n-id="tab-context-zen-edit-title"]'
        );
        subject =
          window.TabContextMenu?.contextTab ||
          (popup.triggerNode && popup.triggerNode.closest ? popup.triggerNode.closest("tab") : null);
      } else if (popup.id === "zenFolderActions") {
        mi = ensureMenuItem("folder", popup, '[data-l10n-id*="rename" i], [id*="rename" i]');
        subject =
          folderFrom(popup.triggerNode) || folderFrom(popup.anchorNode) || folderFrom(lastPointerTarget);
      }
      if (!mi) return;

      mi._ztnSubject = subject;
      mi.hidden = !subject;
      mi.setAttribute("label", subject && hasNote(subject) ? "Delete Note..." : "Add Note...");
    }

    function bindMenu(popup) {
      if (!popup || popup._ztnBound) return;
      popup._ztnBound = true;
      popup.addEventListener("popupshowing", (e) => {
        if (e.target === popup) updateMenu(popup);
      });
    }

    function onPopupShowing(e) {
      const popup = e.target;

      if (overIndicator && !ALLOWED_POPUPS.has(popup.id)) {
        // Let it open - invisibly - and close it as soon as it is shown. Cancelling it instead
        // leaves Zen's own bookkeeping behind: Zen marks the sidebar as "has a popup" before it
        // opens one and only clears that when the popup hides, so a cancelled folder search popup
        // kept the compact sidebar open until another one was shown and hidden.
        popup.setAttribute("ztn-suppress", "true");
        return;
      }

      // popups that did not exist at start-up are bound the first time they show
      if (ALLOWED_POPUPS.has(popup.id)) bindMenu(popup);
    }

    // ---- watchdog ----
    // Whatever happens (a missed mouseleave, a removed indicator, a lost focus, an exception
    // somewhere) a note window that is only being peeked at must close once the pointer is gone,
    // and the sidebar must never stay held without a window.
    function reconcile() {
      if (settleAt && Date.now() >= settleAt) {
        settleAt = 0;
        settleSidebar();
      }
      if (!transient && !sidebarHeld) return;
      try {
        if (transient && !transient.el.isConnected) closeWindow(transient, false, "watchdog: window element is gone");
        const t = transient;
        if (t && t.mode === "peek") {
          const ind = t.subject._ztnIndicator;
          const over = t.el.matches(":hover") || (!!ind && ind.isConnected && ind.matches(":hover"));
          if (over) lastPeekHover = Date.now();
          else if (Date.now() - lastPeekHover > 600) closeWindow(t, true, "watchdog: pointer is not on the note");
        }
        updateHold();
      } catch (e) {
        console.error(LOG, "watchdog", e);
      }
    }

    // ---- backup: export / import of all notes ----
    let toastTimer = 0;
    function toast(message) {
      let t = document.getElementById("ztn-note-toast");
      if (!t) {
        t = h("div", "ztn-note-toast");
        t.id = "ztn-note-toast";
        document.documentElement.appendChild(t);
      }
      t.textContent = message;
      t.setAttribute("show", "");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.removeAttribute("show"), 3500);
    }

    async function pickFile(save) {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext, save ? "Export tab notes" : "Import tab notes", save ? fp.modeSave : fp.modeOpen);
      fp.appendFilter("Tab notes (*.json)", "*.json");
      fp.appendFilters(fp.filterAll);
      if (save) {
        fp.defaultString = "zolfmods-tab-notes-" + new Date().toISOString().slice(0, 10) + ".json";
        fp.defaultExtension = "json";
      }
      const result = await new Promise((resolve) => fp.open(resolve));
      return result === fp.returnOK || result === fp.returnReplace ? fp.file.path : null;
    }

    async function exportNotes() {
      // the notes of every tab / folder that exists right now, in every space
      const notes = {};
      const skipped = [];
      let byAddress = 0;
      const add = (s, title, url) => {
        const raw = getRaw(s);
        if (!raw || !hasText(rawToHtml(raw))) return;
        let k = keyOf(s);
        const entry = {
          t: raw,
          u: (k && store[k] && store[k].u) || Date.now(),
          title,
          text: plainText(rawToHtml(raw)),
        };
        if (url) entry.url = url;
        if (!k) {
          // a tab without an id (Zen did not give it one): such a note is matched by the page address
          if (isFolder(s) || !url) {
            skipped.push({ title, url, reason: "no id and no address" });
            return;
          }
          k = "url:" + url;
          entry.matchedBy = "address";
          byAddress++;
        }
        notes[k] = entry;
      };
      for (const tab of allTabs()) {
        let url = "";
        try {
          url = tab.linkedBrowser.currentURI.spec;
        } catch (e) {}
        add(tab, tab.label || "", url);
      }
      for (const f of allFolders()) add(f, labelOf(f), "");

      const count = Object.keys(notes).length;
      if (skipped.length) console.warn(LOG, "notes that could not be exported", skipped);
      if (!count) {
        toast("There are no notes to export");
        return;
      }
      const path = await pickFile(true);
      if (!path) return;
      const data = {
        app: "ZolfModsTabNotes",
        version: 2,
        exportedAt: new Date().toISOString(),
        notes,
      };
      if (skipped.length) data.skipped = skipped;
      await IOUtils.writeUTF8(path, JSON.stringify(data, null, 2) + "\n"); // indented, one field per line
      toast(
        "Exported " + count + (count === 1 ? " note" : " notes") +
          (byAddress ? " (" + byAddress + " matched by page address)" : "") +
          (skipped.length ? ", " + skipped.length + " could not be exported" : "")
      );
    }

    async function importNotes(replace) {
      const path = await pickFile(false);
      if (!path) return;

      let data;
      try {
        data = await IOUtils.readJSON(path);
      } catch (e) {
        toast("Could not read that file");
        return;
      }
      const incoming = data && typeof data.notes === "object" && data.notes ? data.notes : null;
      if (!incoming) {
        toast("That file does not contain tab notes");
        return;
      }

      for (const w of [...windows]) closeWindow(w, false, "import");

      if (replace) store = {};
      let count = 0;
      const byUrl = {};
      for (const [k, v] of Object.entries(incoming)) {
        if (!v || typeof v.t !== "string" || !hasText(rawToHtml(v.t))) continue;
        if (k.startsWith("url:")) {
          byUrl[k.slice(4)] = v.t; // exported from a tab without an id: goes to tabs with that address
          count++;
          continue;
        }
        const u = Number(v.u) || Date.now();
        if (replace || !store[k] || u >= (store[k].u || 0)) {
          store[k] = { t: v.t, u };
          count++;
        }
      }
      flushStore();

      // the session copy of a tab wins over the file, so bring it in line
      for (const tab of allTabs()) {
        const k = keyOf(tab);
        if (!k) {
          try {
            const raw = byUrl[tab.linkedBrowser.currentURI.spec];
            if (raw && (replace || !getRaw(tab))) SS.setCustomTabValue(tab, KEY, raw);
          } catch (e) {}
          continue;
        }
        try {
          if (store[k]) SS.setCustomTabValue(tab, KEY, store[k].t);
          else if (replace) SS.deleteCustomTabValue(tab, KEY);
        } catch (e) {}
      }
      refreshAll();
      toast("Imported " + count + (count === 1 ? " note" : " notes"));
    }

    // Settings dropdowns whose entries are actions: run the action, then put the setting back to the
    // idle entry (the built-in first entry of a dropdown has the value "none"). Done now, after the
    // action, and once more later in case the settings page writes the value again.
    async function runAction(prefName, actions) {
      const p = Services.prefs;
      const name = ROOT + prefName;
      let action = "";
      try {
        action = p.getStringPref(name, "");
      } catch (e) {}
      if (!actions[action]) return;

      const idle = () => {
        try {
          if (p.getStringPref(name, "") !== "none") p.setStringPref(name, "none");
        } catch (e) {}
      };
      idle();
      try {
        await actions[action]();
      } catch (e) {
        console.error(LOG, prefName + " failed", e);
        toast("The action failed - see the Browser Console");
      } finally {
        idle();
        setTimeout(idle, 1000);
      }
    }

    const runBackupAction = () =>
      runAction("backup", {
        export: () => exportNotes(),
        "import-merge": () => importNotes(false),
        "import-replace": () => importNotes(true),
      });

    const runDeleteAction = () =>
      runAction("delete", {
        cleanup: async () => {
          const n = cleanupLeftovers();
          toast(n ? "Removed " + n + (n === 1 ? " leftover note" : " leftover notes") : "No leftover notes found");
        },
        "delete-all": () => deleteAllNotesData(),
      });

    // ABSOLUTELY everything about notes: every note, the notes file, what older versions of the mod
    // (and the RandomZenTweaks mod) left behind - session data, files and settings
    async function deleteAllNotesData() {
      const prompt = Services.prompt;
      const choice = prompt.confirmEx(
        window,
        "Delete ALL notes data",
        "This deletes every note of every tab and folder, the notes file and everything that older " +
          "versions of this mod (and the RandomZenTweaks mod) left behind. It cannot be undone.\n\n" +
          "Tip: export your notes first.",
        prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING +
          prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL +
          prompt.BUTTON_POS_1_DEFAULT,
        "Delete everything",
        null,
        null,
        null,
        {}
      );
      if (choice !== 0) return;

      for (const w of [...windows]) closeWindow(w, false, "delete all notes data");
      clearTimeout(flushTimer);
      store = {};

      // session data of every tab (both keys) and of closed tabs that still carry a note
      for (const tab of allTabs()) {
        try {
          SS.deleteCustomTabValue(tab, KEY);
          SS.deleteCustomTabValue(tab, LEGACY_KEY);
        } catch (e) {}
      }
      try {
        const closed = SS.getClosedTabDataForWindow(window);
        for (let i = closed.length - 1; i >= 0; i--) {
          const ext = (closed[i] && closed[i].state && closed[i].state.extData) || {};
          if (ext[KEY] || ext[LEGACY_KEY]) SS.forgetClosedTab(window, i);
        }
      } catch (e) {}

      // files
      for (const file of [
        STORE_FILE,
        STORE_FILE + ".tmp",
        STORE_FILE + ".bak",
        LEGACY_STORE_FILE,
        LEGACY_STORE_FILE + ".tmp",
      ]) {
        try {
          await IOUtils.remove(file, { ignoreAbsent: true });
        } catch (e) {}
      }

      // settings of the old mod
      try {
        for (const name of Services.prefs.getChildList("mod.randomzentweaks.tab-notes.")) {
          Services.prefs.clearUserPref(name);
        }
      } catch (e) {}

      refreshAll();
      toast("All notes data deleted");
    }

    // ---- start-up ----
    function onResize() {
      if (transient) placeNear(transient, transient.subject._ztnIndicator || transient.subject);
      for (const w of windows) if (w.mode === "float") clampToViewport(w);
    }

    function init() {
      document.addEventListener("popupshowing", onPopupShowing, true);
      document.addEventListener(
        "popupshown",
        (e) => {
          const p = e.target;
          if (p.hasAttribute && p.hasAttribute("ztn-suppress")) {
            try {
              p.hidePopup();
            } catch (err) {}
          }
        },
        true
      );
      document.addEventListener("popuphidden", (e) => e.target.removeAttribute?.("ztn-suppress"), true);
      for (const id of ALLOWED_POPUPS) bindMenu(document.getElementById(id));
      for (const type of ["mousedown", "contextmenu"]) {
        document.addEventListener(type, (e) => (lastPointerTarget = e.target), true);
      }
      window.addEventListener("resize", onResize);

      // the tab events bubble up to the window, so tabs of every space are covered
      window.addEventListener("SSTabRestored", (e) => refresh(e.target));
      window.addEventListener("TabClose", (e) => closeWindowsOf(e.target, true, "the tab was closed"));
      // tabs restored but not loaded yet get their id / session data a little after they are created
      window.addEventListener("TabOpen", (e) => {
        const tab = e.target;
        setTimeout(() => refresh(tab), 300);
        setTimeout(() => refresh(tab), 2000);
      });
      window.addEventListener("SSWindowStateReady", refreshAll);

      // a tab can become / stop being an Essential, get its id or be loaded at any time
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.target && r.target.localName === "tab") refresh(r.target);
        }
      }).observe(document.documentElement, {
        subtree: true,
        attributes: true,
        attributeFilter: ["zen-essential", "id", "pending"],
      });

      // tabs and folders are created / restored by Zen after start-up (in every space)
      new MutationObserver((records) => {
        if (records.every((r) => r.target.closest && r.target.closest(".ztn-note-card, #ztn-note-toast"))) return;
        clearTimeout(folderTimer);
        folderTimer = setTimeout(() => {
          refreshAll();
          for (const w of [...windows]) if (!w.subject.isConnected) closeWindow(w, true, "its tab / folder left the page");
        }, 300);
      }).observe(document.documentElement, { subtree: true, childList: true });

      // Zen may clear has-popup-menu when another popup closes: put it back while we hold the sidebar
      const tb = toolbox();
      if (tb) {
        new MutationObserver(() => {
          if (sidebarHeld && holdWanted() && !tb.hasAttribute("has-popup-menu")) tb.setAttribute("has-popup-menu", "true");
        }).observe(tb, { attributes: true, attributeFilter: ["has-popup-menu"] });
      }

      // do not lose the last change when the browser is closed right after it
      Services.obs.addObserver(
        {
          observe() {
            if (writePending && storeReady && !writeBlocked) writeStore();
          },
        },
        "quit-application-granted"
      );

      loadStore();
      // session data can arrive a little after startup
      setTimeout(refreshAll, 2000);
      setTimeout(refreshAll, 6000);
      // restoring hundreds of tabs takes a while: look again every 2 s for the first 90 s
      let ticks = 0;
      const startup = setInterval(() => {
        refreshAll();
        if (++ticks >= 45) clearInterval(startup);
      }, 2000);
      setInterval(reconcile, 500);
      setInterval(alignAllFolderIndicators, 400);
    }

    return { init, refreshAll, runBackupAction, runDeleteAction };
  })();

  // =====================================================================================
  // Boot
  // =====================================================================================
  function init() {
    Services.prefs.addObserver(ROOT + "indicator", {
      observe() {
        TabNotes.refreshAll();
      },
    });
    Services.prefs.addObserver(ROOT + "backup", {
      observe() {
        TabNotes.runBackupAction();
      },
    });
    Services.prefs.addObserver(ROOT + "delete", {
      observe() {
        TabNotes.runDeleteAction();
      },
    });
    TabNotes.init();
  }

  if (window.gBrowserInit?.delayedStartupFinished) {
    init();
  } else {
    const obs = {
      observe(subject, topic) {
        if (topic === "browser-delayed-startup-finished" && subject === window) {
          Services.obs.removeObserver(obs, topic);
          init();
        }
      },
    };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
  }
})();
