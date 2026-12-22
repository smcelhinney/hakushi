import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, setUnauthorizedHandler, TABS, type AccountTree, type AiSettings, type Draft, type Folder, type NotSpamResult, type MessageDetail, type MessageItem, type ReplyMode, type Tab, type TabCounts } from "./api";
import { Login } from "./components/Login";
import { Sidebar, type Dragging } from "./components/Sidebar";
import { SelectionPanel } from "./components/SelectionPanel";
import { BlockDialog, type BlockRequest, type BlockResult } from "./components/BlockDialog";
import { MessageList } from "./components/MessageList";
import { Reader } from "./components/Reader";
import { Settings, type SettingsTab } from "./components/Settings";
import { CalendarView, type CalendarFocus } from "./components/CalendarView";
import { CommandPalette, PALETTE_SHORTCUT, type PaletteActions } from "./components/CommandPalette";
import { TodayView } from "./components/TodayView";
import { Composer } from "./components/Composer";
import { IconCalendar, IconHome, IconInbox, IconSearch, IconSettings, LogoMark } from "./components/Icons";
import { loadAppearance, saveAppearance } from "./lib/theme";
import { useRoute, type View } from "./lib/route";
import { splitAccountName } from "./lib/format";

type ListState = { items: MessageItem[]; next: string | null; loading: boolean; error: string | null };
const EMPTY_LIST: ListState = { items: [], next: null, loading: true, error: null };
const byDateDesc = (a: MessageItem, b: MessageItem) => (b.date ?? "").localeCompare(a.date ?? "") || b.id - a.id;
const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong");

function useStoredBool(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : s === "1";
    } catch {
      return initial;
    }
  });
  const set = (nv: boolean) => {
    setV(nv);
    try {
      localStorage.setItem(key, nv ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  return [v, set];
}

export default function App() {
  const [auth, setAuth] = useState<"checking" | "out" | "in">("checking");
  useEffect(() => {
    setUnauthorizedHandler(() => setAuth("out"));
    api.me().then(() => setAuth("in")).catch(() => setAuth("out"));
  }, []);

  if (auth === "checking") return <div className="splash"><LogoMark size={48} /></div>;
  if (auth === "out") return <Login onDone={() => setAuth("in")} />;
  return <Mail onSignOut={async () => { await api.logout().catch(() => {}); setAuth("out"); }} />;
}

function Mail({ onSignOut }: { onSignOut: () => void }) {
  const [route, go] = useRoute();
  const { view, messageId } = route;
  const [tree, setTree] = useState<AccountTree[]>([]);
  const [inboxUnread, setInboxUnread] = useState(0);
  const [unreadOnly, setUnreadOnly] = useStoredBool("ui.unreadOnly", true);
  const [tab, setTabState] = useState<Tab>(() => {
    try {
      const t = localStorage.getItem("ui.tab") as Tab | null;
      return t && (TABS as readonly string[]).includes(t) ? t : "all";
    } catch {
      return "all";
    }
  });
  const setTab = (t: Tab) => {
    setTabState(t);
    try {
      localStorage.setItem("ui.tab", t);
    } catch {
      /* ignore */
    }
  };
  const [tabCounts, setTabCounts] = useState<TabCounts | null>(null);
  // Cmd+K palette, and the event it asked the calendar to show.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [calFocus, setCalFocus] = useState<CalendarFocus | null>(null);
  // Search: local (instant) results first, then the mail servers' results merged in.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  const [searchQ, setSearchQ] = useState(""); // the query whose results are shown
  const [searchItems, setSearchItems] = useState<MessageItem[]>([]);
  const [searchServerPending, setSearchServerPending] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const searchReq = useRef(0);
  const runSearch = useCallback(async (q: string, withServer: boolean) => {
    const id = ++searchReq.current;
    const query = q.trim();
    if (!query) {
      setSearchQ("");
      setSearchItems([]);
      setSearchServerPending(false);
      return;
    }
    setSearchQ(query);
    const local = await api.search(query, "local").catch(() => ({ items: [] as MessageItem[] }));
    if (id !== searchReq.current) return;
    setSearchItems(local.items);
    setSearchNote(`${local.items.length} cached result${local.items.length === 1 ? "" : "s"}`);
    if (!withServer) return;
    setSearchServerPending(true);
    try {
      const server = await api.search(query, "server");
      if (id !== searchReq.current) return;
      setSearchItems((cur) => {
        const merged = new Map(cur.map((m) => [m.id, m]));
        for (const m of server.items) merged.set(m.id, m);
        return [...merged.values()].sort(byDateDesc);
      });
      const failed = server.errors?.length ?? 0;
      setSearchNote(failed ? `Some accounts couldn't be searched (${failed}).` : "Searched your mail servers.");
    } catch {
      if (id === searchReq.current) setSearchNote("Server search failed; showing cached results.");
    } finally {
      if (id === searchReq.current) setSearchServerPending(false);
    }
  }, []);
  // Typing: instant local results; the server search runs when you pause (or press Enter).
  useEffect(() => {
    if (!searchOpen) return;
    const t1 = setTimeout(() => void runSearch(searchValue, false), 150);
    const t2 = setTimeout(() => void runSearch(searchValue, true), 900);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [searchValue, searchOpen, runSearch]);
  const closeSearch = () => {
    searchReq.current++;
    setSearchOpen(false);
    setSearchValue("");
    setSearchQ("");
    setSearchItems([]);
    setSearchServerPending(false);
  };
  const searching = searchOpen && !!searchQ;

  // Compose: the composer, then a 5-second "Sending… Undo" window, then the real send.
  const [composer, setComposer] = useState<{ draft: Draft; error: string | null } | null>(null);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const sendTimer = useRef<number | undefined>(undefined);
  const flash = (text: string) => {
    setToast({ text });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 3500);
  };
  const openCompose = async (mode?: ReplyMode, messageId?: number, to?: string) => {
    if (mode && messageId) {
      try {
        setComposer({ draft: await api.draft(messageId, mode), error: null });
      } catch (e) {
        flash(`Couldn't start a reply: ${errText(e)}`);
      }
      return;
    }
    const folderAccount = view.kind === "folder" ? tree.find((a) => a.folders.some((f) => f.id === view.id))?.id : undefined;
    const accountId = folderAccount ?? tree[0]?.id;
    if (!accountId) return flash("Add a mail account first (Settings → Accounts).");
    setComposer({ draft: { accountId, to: to ? [to] : [], cc: [], subject: "", text: "" }, error: null });
  };
  const saveDraftNow = async (d: Draft): Promise<number | null> => {
    try {
      const r = await api.saveDraft(d);
      void loadFolders();
      if (view.kind === "drafts") void loadList();
      return r.draftId;
    } catch (e) {
      flash(`Couldn't save the draft: ${errText(e)}`);
      return null;
    }
  };
  const closeComposer = async (d: Draft | null) => {
    setComposer(null);
    if (d && (await saveDraftNow(d))) flash("Saved to Drafts");
  };
  const discardComposer = async (d: Draft) => {
    setComposer(null);
    if (d.draftId) {
      const id = d.draftId;
      setList((l) => ({ ...l, items: l.items.filter((i) => i.id !== id || view.kind !== "drafts") }));
      await api.deleteDraft(id).catch(() => {});
      void loadFolders();
      if (view.kind === "drafts") void loadList();
      flash("Draft deleted");
    }
  };
  const openDraft = async (id: number) => {
    try {
      setComposer({ draft: await api.openDraft(id), error: null });
    } catch (e) {
      flash(`Couldn't open the draft: ${errText(e)}`);
    }
  };
  const queueSend = (d: Draft) => {
    setComposer(null);
    window.clearTimeout(sendTimer.current);
    let cancelled = false;
    const undo = () => {
      cancelled = true;
      window.clearTimeout(sendTimer.current);
      setToast(null);
      setComposer({ draft: d, error: null });
    };
    setToast({ text: "Sending…", undo });
    sendTimer.current = window.setTimeout(async () => {
      if (cancelled) return;
      setToast({ text: "Sending…" });
      try {
        const r = await api.send(d);
        flash(r.rejected.length ? `Sent, but rejected for: ${r.rejected.join(", ")}` : "Sent");
        if (d.draftId) {
          void loadFolders();
          if (view.kind === "drafts") void loadList();
        }
      } catch (e) {
        setToast(null);
        setComposer({ draft: d, error: errText(e) });
      }
    }, 5000);
  };
  const [list, setList] = useState<ListState>(EMPTY_LIST);
  const [detail, setDetail] = useState<{ message: MessageDetail | null; loading: boolean; error: string | null }>({ message: null, loading: false, error: null });
  const [settingsOpen, setSettingsOpen] = useState<false | SettingsTab>(false);
  // AI settings decide whether Ask AI shows. Read again whenever Settings closes, in case the key changed.
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  useEffect(() => {
    if (settingsOpen === false) void api.aiSettings().then(setAiSettings, () => setAiSettings(null));
  }, [settingsOpen]);
  const [calTick, setCalTick] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sticky = useRef(new Set<number>()); // read in this view, kept visible until you navigate away
  const reqId = useRef(0);
  const listRef = useRef(list);
  listRef.current = list;


  const loadFolders = useCallback(async () => {
    try {
      setTree(await api.folders());
    } catch {
      /* shown via list errors */
    }
  }, []);

  /** Load the first page (or `limit` items) of the current view, keeping "sticky" read items in place. */
  const loadList = useCallback(
    async (opts: { limit?: number; refresh?: boolean } = {}) => {
      if (view.kind === "calendar" || view.kind === "today") return;
      const id = ++reqId.current;
      setList((l) => ({ ...l, loading: true, error: null }));
      try {
        const limit = opts.limit ?? 50;
        const page =
          view.kind === "inbox"
            ? await api.inbox({ all: !unreadOnly, limit, tab })
            : view.kind === "drafts"
              ? await api.drafts(!!opts.refresh)
              : await api.folderMessages((view as { id: number }).id, { limit, refresh: opts.refresh });
        if (id !== reqId.current) return;
        if ("unread" in page && typeof page.unread === "number") setInboxUnread(page.unread);
        if ("tabs" in page && page.tabs) setTabCounts(page.tabs as TabCounts);
        let items = page.items;
        if (view.kind === "inbox" && unreadOnly && sticky.current.size) {
          const have = new Set(items.map((i) => i.id));
          const keep = listRef.current.items.filter((i) => sticky.current.has(i.id) && !have.has(i.id));
          items = [...items, ...keep].sort(byDateDesc);
        }
        setList({ items, next: page.next, loading: false, error: null });
      } catch (e) {
        if (id === reqId.current) setList((l) => ({ ...l, loading: false, error: errText(e) }));
      }
    },
    [view, unreadOnly, tab],
  );

  const loadMore = async () => {
    const l = listRef.current;
    if (!l.next || view.kind === "calendar" || view.kind === "today") return;
    setList({ ...l, loading: true });
    try {
      const page = view.kind === "inbox" ? await api.inbox({ all: !unreadOnly, before: l.next, tab }) : await api.folderMessages((view as { id: number }).id, { before: l.next });
      setList((cur) => ({ items: [...cur.items, ...page.items.filter((p) => !cur.items.some((c) => c.id === p.id))], next: page.next, loading: false, error: null }));
    } catch (e) {
      setList((cur) => ({ ...cur, loading: false, error: errText(e) }));
    }
  };

  // New view or filter: start fresh.
  useEffect(() => {
    sticky.current.clear();
    setList(EMPTY_LIST);
    void loadList(view.kind === "drafts" ? { refresh: true } : {});
  }, [loadList]);
  useEffect(() => void loadFolders(), [loadFolders]);

  // Live updates from the server.
  const refreshRef = useRef(() => {});
  refreshRef.current = () => {
    setCalTick((t) => t + 1);
    void loadFolders();
    void loadList({ limit: Math.min(200, Math.max(50, listRef.current.items.length)) });
  };
  useEffect(() => {
    let timer: number | undefined;
    const es = new EventSource("/api/events");
    es.addEventListener("changed", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => refreshRef.current(), 400);
    });
    return () => {
      clearTimeout(timer);
      es.close();
    };
  }, []);

  const patchItem = (id: number, patch: Partial<MessageItem>) => {
    setList((l) => ({ ...l, items: l.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
    setSearchItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  };

  // Open a message: fetch body, mark read.
  useEffect(() => {
    if (!messageId) {
      setDetail({ message: null, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setDetail((d) => ({ message: d.message?.id === messageId ? d.message : null, loading: true, error: null }));
    api
      .message(messageId)
      .then(async (m) => {
        if (cancelled) return;
        setDetail({ message: m, loading: false, error: null });
        if (!m.seen) {
          sticky.current.add(m.id);
          patchItem(m.id, { seen: true });
          setInboxUnread((n) => Math.max(0, n - 1));
          await api.setSeen(m.id, true).catch(() => patchItem(m.id, { seen: false }));
        }
      })
      .catch((e) => !cancelled && setDetail({ message: null, loading: false, error: errText(e) }));
    return () => {
      cancelled = true;
    };
  }, [messageId]);

  const navigate = (v: View) => {
    setDrawerOpen(false);
    setCalFocus(null);
    closeSearch();
    go({ view: v, messageId: null });
  };
  const select = (m: MessageItem) => (view.kind === "drafts" ? void openDraft(m.id) : go({ view, messageId: m.id }, messageId !== null));

  const neighbour = (id: number, dir: 1 | -1) => {
    const items = searching ? searchItems : listRef.current.items;
    const i = items.findIndex((m) => m.id === id);
    return i === -1 ? undefined : items[i + dir];
  };

  const archive = async (m: MessageItem) => {
    const next = neighbour(m.id, 1) ?? neighbour(m.id, -1);
    sticky.current.delete(m.id);
    setList((l) => ({ ...l, items: l.items.filter((i) => i.id !== m.id) }));
    setSearchItems((cur) => cur.map((i) => (i.id === m.id ? { ...i, folderId: -1 } : i)));
    if (!m.seen) setInboxUnread((n) => Math.max(0, n - 1));
    if (messageId === m.id) go({ view, messageId: next?.id ?? null }, true);
    try {
      await api.archive(m.id);
    } catch (e) {
      setList((l) => ({ ...l, error: `Archive failed: ${errText(e)}` }));
      void loadList();
    }
  };

  // Multi-select: Shift-click extends a range from the anchor, Cmd/Ctrl-click toggles one message.
  const [multi, setMulti] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const base = useRef<Set<number>>(new Set()); // selection before the current shift-range
  const visibleItems = () => (searching ? searchItems : listRef.current.items);
  const clearMulti = () => {
    setMulti(new Set());
    base.current = new Set();
  };
  const onRowClick = (m: MessageItem, mods?: { shift: boolean; toggle: boolean }) => {
    if (view.kind === "drafts" || !mods || (!mods.shift && !mods.toggle)) {
      clearMulti();
      anchor.current = m.id;
      return select(m);
    }
    const items = visibleItems();
    const start = multi.size ? multi : new Set(messageId !== null ? [messageId] : []);
    let next: Set<number>;
    if (mods.shift) {
      const from = items.findIndex((i) => i.id === (anchor.current ?? messageId ?? m.id));
      const to = items.findIndex((i) => i.id === m.id);
      const [a, b] = from === -1 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
      next = new Set([...base.current, ...items.slice(a, b + 1).map((i) => i.id)]);
      if (anchor.current === null) anchor.current = m.id;
    } else {
      next = new Set(start);
      if (next.has(m.id)) next.delete(m.id);
      else next.add(m.id);
      anchor.current = m.id;
      base.current = next;
    }
    if (next.size >= 2) {
      setMulti(next);
      if (messageId !== null) go({ view, messageId: null }, true);
    } else {
      clearMulti();
      const only = items.find((i) => next.has(i.id));
      if (only) select(only);
    }
  };
  // A new view, filter or search starts a fresh selection; drop ids that left the list.
  useEffect(() => clearMulti(), [view, tab, unreadOnly, searching]);
  useEffect(() => {
    if (!multi.size) return;
    const have = new Set(visibleItems().map((i) => i.id));
    if ([...multi].some((id) => !have.has(id))) setMulti((cur) => new Set([...cur].filter((id) => have.has(id))));
  }, [list.items, searchItems]);
  const multiItems = useMemo(() => (searching ? searchItems : list.items).filter((i) => multi.has(i.id)), [multi, list.items, searchItems, searching]);

  /** Optimistically take messages out of the current list (after archive / move). */
  const dropFromList = (ms: MessageItem[], folderId: number) => {
    const ids = new Set(ms.map((m) => m.id));
    for (const id of ids) sticky.current.delete(id);
    if (!searching) setList((l) => ({ ...l, items: l.items.filter((i) => !ids.has(i.id)) }));
    setSearchItems((cur) => cur.map((i) => (ids.has(i.id) ? { ...i, folderId } : i)));
    if (view.kind === "inbox") setInboxUnread((n) => Math.max(0, n - ms.filter((m) => !m.seen).length));
  };
  const plural = (n: number) => `${n} message${n === 1 ? "" : "s"}`;
  const archiveMany = async (ms: MessageItem[]) => {
    clearMulti();
    dropFromList(ms, -1);
    try {
      const r = await api.archiveMany(ms.map((m) => m.id));
      flash(r.failed.length ? `Archived ${r.archived}; ${r.failed.reduce((n, f) => n + f.count, 0)} failed: ${r.failed[0]!.error}` : `Archived ${plural(r.archived)}`);
      if (r.failed.length) void loadList();
    } catch (e) {
      flash(`Couldn't archive: ${errText(e)}`);
      void loadList();
    }
  };
  const folderName = (f: Folder) => (f.specialUse === "\\Inbox" ? "Inbox" : f.name);
  const moveMany = async (ms: MessageItem[], folder: Folder) => {
    clearMulti();
    dropFromList(ms, folder.id);
    try {
      const r = await api.moveMany(ms.map((m) => m.id), folder.id);
      flash(`Moved ${plural(r.moved)} to ${folderName(folder)}`);
    } catch (e) {
      flash(`Couldn't move: ${errText(e)}`);
      void loadList();
    }
  };

  // Block senders (dialog), then take their mail out of the list straight away.
  const [blockReq, setBlockReq] = useState<BlockRequest | null>(null);
  const senderKey = (a: string) => {
    const s = a.trim().toLowerCase();
    const at = s.lastIndexOf("@");
    return at < 1 ? s : `${s.slice(0, at).replace(/\+.*$/, "")}@${s.slice(at + 1)}`;
  };
  const isBlockedBy = (r: BlockResult, from: string | null) => {
    if (!from) return false;
    const addr = senderKey(from);
    const domain = addr.split("@")[1] ?? "";
    return r.patterns.some((p, i) => (r.kinds[i] === "domain" ? domain === p || domain.endsWith(`.${p}`) : addr === p));
  };
  const blockDone = (r: BlockResult) => {
    setBlockReq(null);
    clearMulti();
    const items = searching ? searchItems : listRef.current.items;
    const gone = items.filter((i) => isBlockedBy(r, i.from.address));
    if (gone.length) dropFromList(gone, -1);
    if (messageId !== null && gone.some((g) => g.id === messageId)) {
      const next = items.find((i) => !gone.includes(i) && i.id !== messageId);
      go({ view, messageId: next?.id ?? null }, true);
    }
    const where = { junk: "Junk", trash: "Trash", archive: "the archive" }[r.action];
    flash(`Blocked ${r.patterns.length === 1 ? r.patterns[0] : `${r.patterns.length} senders`}${r.moved ? `. Moved ${plural(r.moved)} to ${where}.` : "."}`);
    void loadFolders();
  };

  // "Not spam": clear the spam badge on that sender's mail in the list, explain what happened.
  const notSpamDone = (m: MessageItem, r: NotSpamResult) => {
    const sender = m.from.address ? senderKey(m.from.address) : null;
    const clear = (i: MessageItem) => (i.id === m.id || (r.trusted && i.from.address && senderKey(i.from.address) === sender) ? { ...i, triage: i.triage ? { ...i.triage, isSpam: false } : i.triage } : i);
    setList((l) => ({ ...l, items: l.items.map(clear) }));
    setSearchItems((cur) => cur.map(clear));
    if (r.movedToInbox && view.kind === "folder") dropFromList([m], -1);
    flash(
      [
        r.trusted ? `Not spam. Mail from ${r.trusted} won't be marked as spam again.` : "Marked as not spam.",
        r.movedToInbox ? "Moved to Inbox." : "",
        r.unblocked ? "Unblocked them too." : "",
        r.stillBlockedBy ? `Everyone at ${r.stillBlockedBy} is still blocked.` : "",
      ].filter(Boolean).join(" "),
    );
  };

  // Drag a message (or the multi-selection) from the list onto a folder of the same account.
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const startDrag = (m: MessageItem | null) => {
    if (!m) return setDragging(null);
    const ms = multi.has(m.id) && multiItems.length > 1 ? multiItems : [m];
    const one = <T,>(xs: T[]) => (new Set(xs).size === 1 ? xs[0]! : null);
    setDragging({ ids: ms.map((x) => x.id), accountId: one(ms.map((x) => x.accountId)) ?? -1, folderId: one(ms.map((x) => x.folderId)) ?? -1 });
  };
  const moveTo = async (m: MessageItem, folder: Folder) => {
    const next = neighbour(m.id, 1) ?? neighbour(m.id, -1);
    dropFromList([m], folder.id);
    if (messageId === m.id && !searching) go({ view, messageId: next?.id ?? null }, true);
    try {
      await api.move(m.id, folder.id);
      flash(`Moved to ${folderName(folder)}`);
    } catch (e) {
      flash(`Couldn't move: ${errText(e)}`);
      void loadList();
    }
  };

  const toggleSeen = async (m: MessageItem) => {
    const seen = !m.seen;
    patchItem(m.id, { seen });
    if (seen) sticky.current.add(m.id);
    setInboxUnread((n) => Math.max(0, n + (seen ? -1 : 1)));
    if (detail.message?.id === m.id) setDetail((d) => (d.message ? { ...d, message: { ...d.message, seen } } : d));
    await api.setSeen(m.id, seen).catch(() => patchItem(m.id, { seen: m.seen }));
  };

  const refresh = async () => {
    if (view.kind === "inbox") {
      await Promise.all(tree.map((a) => api.syncAccount(a.id).catch(() => {})));
      void loadList();
    } else if (view.kind === "folder") void loadList({ refresh: true });
  };

  // Cmd+K / Ctrl+K: the palette. Works everywhere except while writing a message.
  const composerOpen = useRef(false);
  composerOpen.current = !!composer;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      if (composerOpen.current) return;
      e.preventDefault();
      e.stopPropagation();
      setPaletteOpen((o) => !o);
    };
    addEventListener("keydown", on, true);
    return () => removeEventListener("keydown", on, true);
  }, []);
  const listViews = view.kind === "inbox" || view.kind === "folder";
  const paletteActions: PaletteActions = {
    navigate: (v) => {
      setSettingsOpen(false);
      navigate(v);
    },
    openMessage: (id) => {
      setSettingsOpen(false);
      closeSearch();
      go({ view: listViews ? view : { kind: "inbox" }, messageId: id });
    },
    openEvent: (e) => {
      setSettingsOpen(false);
      navigate({ kind: "calendar" });
      setCalFocus({ event: e, n: Date.now() });
    },
    compose: (to) => void openCompose(undefined, undefined, to),
    settings: (t) => setSettingsOpen(t),
    setMode: (mode) => {
      saveAppearance({ ...loadAppearance(), mode });
      flash(mode === "system" ? "Following your system's light or dark setting" : mode === "dark" ? "Dark mode" : "Light mode");
    },
    refresh: () => {
      if (listViews) void refresh();
      else void Promise.all(tree.map((a) => api.syncAccount(a.id).catch(() => {})));
      flash("Checking for new mail…");
    },
    showAllResults: (q) => {
      setSettingsOpen(false);
      if (!listViews && view.kind !== "drafts") go({ view: { kind: "inbox" }, messageId: null });
      setSearchOpen(true);
      setSearchValue(q);
    },
    signOut: onSignOut,
  };

  // Keyboard shortcuts.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    if (paletteOpen || settingsOpen || view.kind === "calendar" || view.kind === "today" || e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as HTMLElement)?.closest("input, textarea, select, [contenteditable]")) return;
    if (composer) return;
    if (e.key === "/") {
      e.preventDefault();
      setSearchOpen(true);
      return;
    }
    if (e.key === "c") {
      e.preventDefault();
      void openCompose();
      return;
    }
    if (messageId && (e.key === "r" || e.key === "a" || e.key === "f")) {
      e.preventDefault();
      void openCompose(e.key === "r" ? "reply" : e.key === "a" ? "replyAll" : "forward", messageId);
      return;
    }
    if (multiItems.length >= 2) {
      if (e.key === "Escape") clearMulti();
      else if (e.key === "e") void archiveMany(multiItems);
      return;
    }
    const items = searching ? searchItems : listRef.current.items;
    const current = items.find((i) => i.id === messageId);
    if (e.key === "j" || e.key === "k") {
      const target = current ? neighbour(current.id, e.key === "j" ? 1 : -1) : items[0];
      if (target) select(target);
    } else if (e.key === "e" && current) void archive(current);
    else if (e.key === "u" && current) void toggleSeen(current);
    else if (e.key === "Escape" && messageId) go({ view, messageId: null });
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysRef.current(e);
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  const { title, subtitle } = useMemo(() => {
    if (view.kind === "inbox") return { title: "Unified Inbox", subtitle: unreadOnly ? `${inboxUnread} unread` : "All mail" };
    if (view.kind === "calendar" || view.kind === "today") return { title: "", subtitle: "" };
    if (view.kind === "drafts") return { title: "Drafts", subtitle: "Saved in each account's Drafts folder" };
    for (const a of tree) {
      const f = a.folders.find((x) => x.id === view.id);
      if (f) {
        const { label, email } = splitAccountName(a.name, a.email);
        return { title: f.specialUse === "\\Inbox" ? "Inbox" : f.name, subtitle: email ? `${label} · ${email}` : label };
      }
    }
    return { title: "Folder", subtitle: "" };
  }, [view, tree, unreadOnly, inboxUnread]);

  const selectedItem = (searching ? searchItems : list.items).find((i) => i.id === messageId);

  return (
    <div className={`app ${messageId ? "show-reader" : ""} ${drawerOpen ? "drawer-open" : ""} ${view.kind === "calendar" || view.kind === "today" ? "calendar-mode" : ""}`}>
      <aside className="rail" aria-label="Sections">
        <div className="rail-logo"><LogoMark size={34} /></div>
        <button className={`rail-btn ${view.kind === "today" ? "active" : ""}`} title="Home" onClick={() => navigate({ kind: "today" })}><IconHome /></button>
        <button className={`rail-btn ${view.kind === "inbox" || view.kind === "folder" ? "active" : ""}`} title="Mail" onClick={() => navigate({ kind: "inbox" })}><IconInbox /></button>
        <button className={`rail-btn ${view.kind === "calendar" ? "active" : ""}`} title="Calendar" onClick={() => navigate({ kind: "calendar" })}><IconCalendar /></button>
        <button className="rail-btn" title={`Search and commands (${PALETTE_SHORTCUT})`} onClick={() => setPaletteOpen(true)}><IconSearch /></button>
        <div className="grow" />
        <button className="rail-btn" title="Settings" onClick={() => setSettingsOpen("accounts")}><IconSettings /></button>
      </aside>

      <div className="drawer-scrim" onClick={() => setDrawerOpen(false)} />
      <div className="sidebar-wrap">
        <Sidebar
          accounts={tree}
          unread={inboxUnread}
          view={view}
          onNavigate={navigate}
          dragging={dragging}
          onDropMessage={(f) => {
            const items = searching ? searchItems : list.items;
            const ms = dragging ? items.filter((i) => dragging.ids.includes(i.id)) : [];
            setDragging(null);
            if (ms.length === 1) void moveTo(ms[0]!, f);
            else if (ms.length > 1) void moveMany(ms, f);
          }}
        />
        <div className="mobile-only drawer-links">
          <button className="nav-item" onClick={() => navigate({ kind: "today" })}><IconHome size={16} /> Home</button>
          <button className="nav-item" onClick={() => navigate({ kind: "calendar" })}><IconCalendar size={16} /> Calendar</button>
          <button className="nav-item" onClick={() => { setDrawerOpen(false); setPaletteOpen(true); }}><IconSearch size={16} /> Search</button>
          <button className="nav-item" onClick={() => { setDrawerOpen(false); setSettingsOpen("accounts"); }}><IconSettings size={16} /> Settings</button>
        </div>
      </div>

      {view.kind === "today" && (
        <TodayView
          tick={calTick}
          onOpenMessage={(id) => go({ view: { kind: "inbox" }, messageId: id })}
          onOpenCalendar={() => navigate({ kind: "calendar" })}
          onMenu={() => setDrawerOpen(true)}
          onOpenSettings={() => setSettingsOpen("ai")}
        />
      )}

      {view.kind === "calendar" && (
        <CalendarView accounts={tree} tick={calTick} focus={calFocus} onOpenSettings={() => setSettingsOpen("calendars")} onMenu={() => setDrawerOpen(true)} />
      )}

      <MessageList
        title={searching ? "Search" : title}
        subtitle={searching ? `“${searchQ}” · ${searchItems.length} result${searchItems.length === 1 ? "" : "s"}` : subtitle}
        items={searching ? searchItems : list.items}
        loading={searching ? false : list.loading}
        error={searching ? null : list.error}
        hasMore={!searching && !!list.next}
        selectedId={messageId}
        unreadOnly={view.kind === "inbox" && !searching ? unreadOnly : null}
        showAccount={view.kind === "inbox" || view.kind === "drafts" || searching}
        onToggleUnread={() => setUnreadOnly(!unreadOnly)}
        onSelect={onRowClick}
        multi={multi}
        onArchive={archive}
        onDragMessage={startDrag}
        onToggleSeen={toggleSeen}
        onRefresh={refresh}
        onLoadMore={loadMore}
        onMenu={() => setDrawerOpen(true)}
        tab={view.kind === "inbox" ? tab : null}
        tabCounts={view.kind === "inbox" ? tabCounts : null}
        onTab={setTab}
        search={{ open: searchOpen, value: searchValue, active: searching, serverPending: searchServerPending, note: searchNote }}
        onSearchOpen={() => setSearchOpen(true)}
        onSearchChange={setSearchValue}
        onSearchSubmit={() => void runSearch(searchValue, true)}
        onSearchClose={closeSearch}
        onCompose={() => void openCompose()}
        draftMode={view.kind === "drafts"}
        onDeleteDraft={async (m) => {
          if (!confirm(`Delete the draft "${m.subject || "(no subject)"}"?`)) return;
          setList((l) => ({ ...l, items: l.items.filter((i) => i.id !== m.id) }));
          await api.deleteDraft(m.id).catch((e) => flash(`Couldn't delete: ${errText(e)}`));
          void loadFolders();
        }}
      />

      {multiItems.length >= 2 ? (
        <SelectionPanel
          items={multiItems}
          accounts={tree}
          onArchive={() => void archiveMany(multiItems)}
          onMove={(f) => void moveMany(multiItems, f)}
          onBlock={() => setBlockReq({ kind: "many", addresses: [...new Set(multiItems.map((i) => i.from.address).filter((a): a is string => !!a))] })}
          onClear={clearMulti}
        />
      ) : (
      <Reader
        message={detail.message}
        loading={detail.loading}
        error={detail.error}
        onBack={() => go({ view, messageId: null })}
        onArchive={() => (selectedItem ?? detail.message) && archive((selectedItem ?? detail.message)!)}
        onMarkUnread={() => {
          const m = selectedItem ?? detail.message;
          if (m && m.seen) void toggleSeen({ ...m, seen: true });
          go({ view, messageId: null });
        }}
        onReply={(mode) => messageId && void openCompose(mode, messageId)}
        onComposeTo={(to, subject, text, accountId) => setComposer({ draft: { accountId, to: [to], cc: [], subject, text }, error: null })}
        onBlock={(m) => setBlockReq({ kind: "single", address: m.from.address!, name: m.from.name, isNewsletter: !!m.unsubscribe })}
        onNotSpam={notSpamDone}
        canAsk={!!aiSettings?.keys.claude && !!detail.message && !aiSettings.excludedAccounts.includes(detail.message.accountId)}
      />
      )}

      {paletteOpen && <CommandPalette accounts={tree} actions={paletteActions} onClose={() => setPaletteOpen(false)} />}
      {blockReq && <BlockDialog request={blockReq} onClose={() => setBlockReq(null)} onDone={blockDone} />}
      {composer && (
        <Composer
          key={JSON.stringify(composer.draft.replyTo ?? "new")}
          initial={composer.draft}
          accounts={tree}
          error={composer.error}
          onSend={queueSend}
          onClose={closeComposer}
          onSaveDraft={saveDraftNow}
          onDiscard={discardComposer}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button className="link" onClick={toast.undo}>Undo</button>}
        </div>
      )}

      {settingsOpen && (
        <Settings
          key={settingsOpen}
          initialTab={settingsOpen}
          tree={tree}
          onClose={() => setSettingsOpen(false)}
          onChanged={() => { void loadFolders(); void loadList(); setCalTick((t) => t + 1); }}
          onSignOut={onSignOut}
        />
      )}
    </div>
  );
}
