// Like / bookmark / repost from the player window (F-4C, docs/architecture.md §6.8).
// The ONLY place this extension sends requests of its own to X (design principle 7 exception):
// exactly one mutation per user action, never retried automatically.

import type { ReadonlySignal } from "@preact/signals";
import { computed, signal } from "@preact/signals";
import {
  buildRequest,
  classifyResponse,
  clientLanguage,
  extractQueryIds,
  extractXWebQueryIds,
  flagOf,
  isValidQueryId,
  noticeText,
  operationFor,
  operationNameFor,
  operationOf,
  type PostAction,
  type PostActionResult,
  readCsrfToken,
} from "@/lib/post-actions/logic";
import {
  addQueryId,
  type CachedQueryId,
  isComplete,
  type KnownQueryIds,
  NO_QUERY_IDS,
  parseCache,
  serializeCache,
} from "@/lib/post-actions/query-ids";
import { clientOfScript, createScriptScanner, pageScriptUrls } from "@/lib/post-actions/scripts";
import type { Store } from "@/lib/store";
import type { PostActionOperation, XClient } from "@/shared/constants";
import { POST_ACTION_OPERATIONS, QUERY_ID_CACHE_KEY } from "@/shared/constants";
import type { PlaylistItem, PostFlags } from "@/shared/types";

export type {
  PostAction,
  PostActionFailure,
  PostActionResult,
} from "@/lib/post-actions/logic";
export { extractQueryIds } from "@/lib/post-actions/logic";

export interface PostActions {
  toggle(postId: string, action: PostAction): Promise<PostActionResult>;
  /** `operation` is the name in the URL, i.e. the client's own name. */
  learnQueryId(operation: string, queryId: string, client?: XClient): void;
  /** True once the ids of the like / repost mutations are known for the page's client. */
  ready: ReadonlySignal<boolean>;
  /** `${postId}:${action}` keys currently being sent (double-click guard). */
  pending: ReadonlySignal<Set<string>>;
  dispose(): void;
}

/** chrome.storage.session subset (injectable for tests). */
export interface QueryIdStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface PostActionsDeps {
  store: Store;
  fetchImpl?: typeof fetch;
  /** Defaults to the ct0 cookie of document.cookie. */
  getCsrfToken?: () => string | null;
  /** URLs of X's client scripts on the page now (either client). Defaults to pageScriptUrls. */
  getBundleUrls?: () => string[];
  /** Defaults to chrome.storage.session; null disables caching. */
  storage?: QueryIdStorage | null;
  /** Delay before the background bundle scan after start-up. Negative disables it. */
  preloadDelayMs?: number;
  /** Defaults to navigator.language. */
  getLanguage?: () => string | undefined;
}

const DEFAULT_PRELOAD_DELAY_MS = 5000;

export function pendingKey(postId: string, action: PostAction): string {
  return `${postId}:${action}`;
}

function defaultStorage(): QueryIdStorage | null {
  try {
    const session = globalThis.chrome?.storage?.session;
    if (session === undefined) {
      return null;
    }
    return {
      get: (key) => session.get(key),
      set: (items) => session.set(items),
    };
  } catch {
    return null;
  }
}

/** Current flags of `postId` from any item that knows them (playing item first). */
function findFlags(store: Store, postId: string): PostFlags | undefined {
  const { auto, manual } = store.playlist.peek();
  const candidates: (PlaylistItem | null)[] = [
    store.currentItem.peek(),
    ...auto.items,
    ...manual.items,
  ];
  for (const item of candidates) {
    if (item !== null && item.postId === postId && item.post !== undefined) {
      return item.post;
    }
  }
  return undefined;
}

export function createPostActions(deps: PostActionsDeps): PostActions {
  const { store } = deps;
  const fetchImpl: typeof fetch = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const getCsrfToken =
    deps.getCsrfToken ??
    (() => {
      try {
        return readCsrfToken(document.cookie);
      } catch {
        return null;
      }
    });
  const getBundleUrls = deps.getBundleUrls ?? pageScriptUrls;
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  const getLanguage =
    deps.getLanguage ??
    (() => {
      try {
        return navigator.language;
      } catch {
        return undefined;
      }
    });

  const known = signal<KnownQueryIds>(NO_QUERY_IDS);
  const pageClient = signal<XClient>("legacy");
  const pendingSet = signal<Set<string>>(new Set());
  const ready = computed(() => isComplete(known.value[pageClient.value]));
  const scanner = createScriptScanner(fetchImpl);
  let observedClient: XClient | null = null;
  let cached: CachedQueryId[] = [];
  let filling: Promise<void> = Promise.resolve();

  /** The client this page runs, judged by the scripts it has loaded. Ids are never mixed. */
  function refreshClient(): XClient {
    const clients = new Set(getBundleUrls().map(clientOfScript));
    pageClient.value = clients.has("x-web")
      ? "x-web"
      : clients.has("legacy")
        ? "legacy"
        : (observedClient ?? "legacy");
    return pageClient.peek();
  }

  /** Never rejects: only a cache. set() throws synchronously after an extension update. */
  async function persist(): Promise<void> {
    if (storage === null) {
      return;
    }
    try {
      await storage.set({ [QUERY_ID_CACHE_KEY]: serializeCache(known.peek(), cached) });
    } catch {
      // The ids stay in memory; the next page load scans the scripts again.
    }
  }

  /**
   * Takes over cached ids whose script the page has loaded (ids change with each deploy). Judged
   * on every use, because x-web may load that script long after start-up.
   */
  async function useCache(client: XClient): Promise<void> {
    if (storage === null) {
      return;
    }
    try {
      cached = parseCache((await storage.get(QUERY_ID_CACHE_KEY))[QUERY_ID_CACHE_KEY]);
    } catch {
      return; // The script scan fills the ids.
    }
    const urls = new Set(getBundleUrls());
    let next = known.peek();
    for (const { client: owner, operation, queryId, url } of cached) {
      if (owner === client && urls.has(url)) {
        next = addQueryId(next, client, operation, { queryId, source: "cache", url });
      }
    }
    known.value = next;
  }

  async function scanScripts(client: XClient, isDone: () => boolean): Promise<void> {
    const before = known.peek();
    const extract = client === "x-web" ? extractXWebQueryIds : extractQueryIds;
    await scanner.scan(client, getBundleUrls(), (url, source) => {
      const found = extract(source);
      let next = known.peek();
      for (const operation of POST_ACTION_OPERATIONS) {
        const queryId = found[operation];
        if (queryId !== undefined) {
          next = addQueryId(next, client, operation, { queryId, source: "script", url });
        }
      }
      known.value = next;
      return isDone();
    });
    if (known.peek() !== before) {
      void persist();
    }
  }

  /**
   * Fills missing ids from the cache, then from the page's scripts. Without `operation`: those of
   * the buttons. Calls run one after another, so a script is never read twice.
   */
  function ensureQueryIds(operation?: PostActionOperation): Promise<void> {
    filling = filling
      .then(async () => {
        const client = refreshClient();
        const isDone = () => {
          const ids = known.peek()[client];
          return isComplete(ids) && (operation === undefined || ids[operation] !== undefined);
        };
        const isEnough = () =>
          operation === undefined ? isDone() : known.peek()[client][operation] !== undefined;
        if (!isEnough()) {
          await useCache(client);
        }
        if (!isEnough()) {
          await scanScripts(client, isDone);
        }
      })
      .catch(() => undefined);
    return filling;
  }

  const preloadDelay = deps.preloadDelayMs ?? DEFAULT_PRELOAD_DELAY_MS;
  const preloadTimer =
    preloadDelay >= 0
      ? setTimeout(() => {
          // Nothing to prepare while the buttons are switched off (S-20).
          if (store.settings.peek().postActions) {
            void ensureQueryIds();
          }
        }, preloadDelay)
      : null;

  function setPending(key: string, on: boolean): void {
    const next = new Set(pendingSet.peek());
    if (on) {
      next.add(key);
    } else {
      next.delete(key);
    }
    pendingSet.value = next;
  }

  function report(result: PostActionResult, on: boolean): PostActionResult {
    store.setNotice({ kind: result.ok ? "info" : "error", text: noticeText(result, on) });
    return result;
  }

  async function send(postId: string, action: PostAction, on: boolean): Promise<PostActionResult> {
    const operation = operationFor(action, on);
    const csrf = getCsrfToken();
    if (csrf === null) {
      return { ok: false, action, reason: "unauthorized" };
    }
    if (
      operationNameFor(refreshClient(), operation) !== null &&
      known.peek()[pageClient.peek()][operation] === undefined
    ) {
      await ensureQueryIds(operation);
    }
    const learned = known.peek()[refreshClient()][operation];
    if (learned === undefined) {
      return { ok: false, action, reason: "no-query-id" };
    }
    const request = buildRequest(operation, learned, postId, csrf, clientLanguage(getLanguage()));
    let response: Response;
    try {
      response = await fetchImpl(request.url, request.init);
    } catch {
      return { ok: false, action, reason: "network" };
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const verdict = classifyResponse(response.status, body, learned.client);
    if (!verdict.ok) {
      // 404: X wants its own per-request signature header, which we cannot reproduce. The
      // query id itself is correct, so it is kept (no resend, no re-learning).
      if (verdict.message !== undefined) {
        console.warn(
          `x-auto-playlist: ${learned.name} failed (status ${verdict.status}, code ${verdict.code ?? "-"}): ${verdict.message}`,
        );
      }
      return {
        ok: false,
        action,
        reason: verdict.reason,
        status: verdict.status,
        ...(verdict.code !== undefined ? { code: verdict.code } : {}),
      };
    }
    store.setPostFlags(postId, { [flagOf(action)]: on });
    return { ok: true, action, on };
  }

  return {
    ready,
    pending: pendingSet,
    async toggle(postId, action) {
      if (!store.settings.peek().postActions) {
        return { ok: false, action, reason: "disabled" };
      }
      const key = pendingKey(postId, action);
      if (pendingSet.peek().has(key)) {
        // Double-click guard: one request per user action. The ignored press shows nothing.
        return { ok: false, action, reason: "unknown" };
      }
      const on = findFlags(store, postId)?.[flagOf(action)] !== true;
      setPending(key, true);
      try {
        return report(await send(postId, action, on), on);
      } catch {
        return report({ ok: false, action, reason: "unknown" }, on);
      } finally {
        setPending(key, false);
      }
    },
    learnQueryId(name, queryId, client = "legacy") {
      const operation = operationOf(client, name);
      if (operation === null || !isValidQueryId(queryId)) {
        return;
      }
      observedClient = client;
      refreshClient();
      const next = addQueryId(known.peek(), client, operation, {
        queryId,
        source: "observed",
        url: "",
      });
      if (next !== known.peek()) {
        known.value = next;
        // Without a script URL the id cannot be cached, and the stored ones must stay as they are.
        if (next[client][operation]?.url !== "") {
          void persist();
        }
      }
    },
    dispose() {
      scanner.dispose();
      if (preloadTimer !== null) {
        clearTimeout(preloadTimer);
      }
    },
  };
}
