import { computed, signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostActions, type PostAction, type QueryIdStorage } from "@/lib/post-actions";
import { clientOfScript, pageScriptUrls, SCAN_LIMIT } from "@/lib/post-actions/scripts";
import type { PlaylistState, Store } from "@/lib/store";
import { QUERY_ID_CACHE_KEY, X_WEB_BEARER } from "@/shared/constants";
import type { PostFlags } from "@/shared/types";
import { DEFAULT_SETTINGS } from "@/shared/types";
import { X_WEB_IDS, X_WEB_PARAMS, X_WEB_SOURCE } from "./x-web-source";

const ASSETS = "https://abs.twimg.com/x-web/x-web/assets/";
const ACTIONS_URL = `${ASSETS}deed97f77-cb93ee9efd690.js`;
const LEGACY_URL = "https://abs.twimg.com/responsive-web/client-web/main.abc123.js";
const LEGACY_SOURCE = `{queryId:"legacyQ",operationName:"FavoriteTweet"}`;
const asset = (index: number) => `${ASSETS}c${index}.js`;
const LIKE_URL = `https://api.x.com/graphql/${X_WEB_IDS.FavoriteTweet}/FavoriteTweet`;
const FLAGS: PostFlags = { favorited: false, bookmarked: false, retweeted: false };

function memoryStorage(initial?: unknown) {
  const saved: Record<string, unknown> =
    initial === undefined ? {} : { [QUERY_ID_CACHE_KEY]: initial };
  const storage: QueryIdStorage = {
    get: async (key) => (key in saved ? { [key]: saved[key] } : {}),
    set: async (items) => {
      Object.assign(saved, items);
    },
  };
  return { storage, value: () => saved[QUERY_ID_CACHE_KEY] };
}

function cacheOf(url: string, ids: Record<string, string> = X_WEB_IDS) {
  return {
    entries: Object.entries(ids).map(([operation, queryId]) => ({
      client: "x-web",
      operation,
      queryId,
      url,
    })),
  };
}

function setup(
  opts: {
    /** Mutable: the scripts "on the page". */
    urls?: string[];
    sources?: Record<string, string>;
    flags?: PostFlags;
    storage?: QueryIdStorage;
    respond?: () => Response | Promise<Response>;
    /** Called for every script read; may throw to simulate a network error. */
    onScript?: (url: string) => void | Promise<void>;
    preloadDelayMs?: number;
    enabled?: boolean;
  } = {},
) {
  const urls = opts.urls ?? [asset(1), ACTIONS_URL];
  const sources: Record<string, string> = {
    [ACTIONS_URL]: X_WEB_SOURCE,
    [LEGACY_URL]: LEGACY_SOURCE,
    ...opts.sources,
  };
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const setPostFlags = vi.fn();
  const notices: string[] = [];
  const post = opts.flags ?? FLAGS;
  const store = {
    settings: signal({ ...DEFAULT_SETTINGS, postActions: opts.enabled ?? true }),
    playlist: signal({
      mode: "auto",
      auto: { pageKey: "home", items: [{ postId: "100", post }] },
      manual: { items: [], lastPlayedId: null },
    } as unknown as PlaylistState),
    currentItem: computed(() => null),
    setPostFlags,
    setNotice: (notice: { kind: string } | null) => notices.push(notice?.kind ?? ""),
  } as unknown as Store;
  // Every request goes through this stub: nothing is ever sent to X.
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (init?.method === "POST") {
      return opts.respond?.() ?? Response.json({ data: { favorite_tweet: "Done" } });
    }
    await opts.onScript?.(url);
    return new Response(sources[url] ?? "export{};");
  }) as typeof fetch;
  const postActions = createPostActions({
    store,
    fetchImpl,
    getCsrfToken: () => "csrf123",
    getBundleUrls: () => urls,
    storage: opts.storage ?? null,
    preloadDelayMs: opts.preloadDelayMs ?? -1,
    getLanguage: () => "ja-JP",
  });
  const sent = () => calls.filter((call) => call.init?.method === "POST");
  const scanned = () => calls.filter((c) => c.init?.method !== "POST").map((c) => c.url);
  return { urls, sources, calls, sent, scanned, postActions, setPostFlags, notices };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("x-web: what is sent", () => {
  it.each<[PostAction, Partial<PostFlags>, keyof typeof X_WEB_IDS, string]>([
    ["like", {}, "FavoriteTweet", "FavoriteTweet"],
    ["like", { favorited: true }, "UnfavoriteTweet", "likeButtonControlUnfavoriteMutation"],
    ["repost", {}, "CreateRetweet", "CreateRetweet"],
    ["repost", { retweeted: true }, "DeleteRetweet", "retweetButtonUnretweetMutation"],
  ])("%s with %o → one %s request", async (action, flags, operation, name) => {
    const t = setup({ flags: { ...FLAGS, ...flags } });
    const result = await t.postActions.toggle("100", action);
    expect(result.ok).toBe(true);
    expect(t.postActions.ready.value).toBe(true);
    expect(t.sent()).toHaveLength(1);
    const [call] = t.sent();
    const queryId = X_WEB_IDS[operation];
    expect(call?.url).toBe(`https://api.x.com/graphql/${queryId}/${name}`);
    expect(call?.init?.credentials).toBe("include");
    // Exactly these headers: in particular no x-client-transaction-id.
    expect(call?.init?.headers).toEqual({
      authorization: `Bearer ${X_WEB_BEARER}`,
      "x-csrf-token": "csrf123",
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": "ja",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(call?.init?.body))).toEqual({
      queryId,
      variables: { tweetId: "100" },
    });
  });

  it("reads the scripts without cookies and from the HTTP cache", async () => {
    const t = setup();
    await t.postActions.toggle("100", "like");
    expect(t.calls[0]?.init).toMatchObject({ credentials: "omit", cache: "force-cache" });
  });

  it.each([{}, { data: null }])("200 with %j is a failure and is not resent", async (body) => {
    const t = setup({ respond: () => Response.json(body) });
    expect(await t.postActions.toggle("100", "like")).toEqual({
      ok: false,
      action: "like",
      reason: "unknown",
      status: 200,
    });
    expect(t.sent()).toHaveLength(1);
    expect(t.setPostFlags).not.toHaveBeenCalled();
    expect(t.notices).toEqual(["error"]);
  });

  it("403 (e.g. csrf mismatch, code 353) is reported once and not resent", async () => {
    const t = setup({
      respond: () => Response.json({ errors: [{ code: 353 }] }, { status: 403 }),
    });
    expect(await t.postActions.toggle("100", "like")).toMatchObject({
      ok: false,
      reason: "unauthorized",
      status: 403,
    });
    expect(t.sent()).toHaveLength(1);
  });

  it("a second press during the scan or the request sends nothing", async () => {
    const t = setup();
    const results = await Promise.all([
      t.postActions.toggle("100", "like"),
      t.postActions.toggle("100", "like"),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect(t.sent()).toHaveLength(1);
  });

  it("bookmarks are not supported: nothing is read or sent", async () => {
    const t = setup();
    t.postActions.learnQueryId("CreateBookmark", "legacyBm");
    expect(await t.postActions.toggle("100", "bookmark")).toEqual({
      ok: false,
      action: "bookmark",
      reason: "no-query-id",
    });
    expect(t.calls).toEqual([]);
  });
});

describe("which id is used", () => {
  it("observed > script > cache", async () => {
    const stale = { ...X_WEB_IDS, FavoriteTweet: "cachedQ" } as Record<string, string>;
    const { storage } = memoryStorage(cacheOf(ACTIONS_URL, stale));
    const cachedOnly = setup({ storage });
    await cachedOnly.postActions.toggle("100", "like");
    expect(cachedOnly.sent()[0]?.url).toContain("/cachedQ/");

    // An incomplete cache leads to a scan, whose ids replace the cached ones.
    const partial = memoryStorage(cacheOf(ACTIONS_URL, { FavoriteTweet: "cachedQ" }));
    const t = setup({ storage: partial.storage });
    await t.postActions.toggle("100", "repost");
    await t.postActions.toggle("100", "like");
    expect(t.sent()[1]?.url).toBe(LIKE_URL);

    t.postActions.learnQueryId("FavoriteTweet", "observedQ", "x-web");
    await t.postActions.toggle("100", "like");
    expect(t.sent()[2]?.url).toBe("https://api.x.com/graphql/observedQ/FavoriteTweet");
  });

  it("a later scan does not replace an observed id", async () => {
    const t = setup();
    t.postActions.learnQueryId("FavoriteTweet", "observedQ", "x-web");
    await t.postActions.toggle("100", "repost");
    await t.postActions.toggle("100", "like");
    expect(t.sent()[1]?.url).toBe("https://api.x.com/graphql/observedQ/FavoriteTweet");
  });

  it("an x-web page ignores ids and scripts of the old client", async () => {
    const t = setup({ urls: [LEGACY_URL, ACTIONS_URL] });
    t.postActions.learnQueryId("FavoriteTweet", "legacyObserved");
    await t.postActions.toggle("100", "like");
    expect(t.scanned()).toEqual([ACTIONS_URL]);
    expect(t.sent()[0]?.url).toBe(LIKE_URL);
  });

  it("an old-client page ignores x-web ids", async () => {
    const t = setup({ urls: [LEGACY_URL] });
    t.postActions.learnQueryId("FavoriteTweet", "xWebObserved", "x-web");
    await t.postActions.toggle("100", "like");
    expect(t.sent()[0]?.url).toBe("https://x.com/i/api/graphql/legacyQ/FavoriteTweet");
    expect(JSON.parse(String(t.sent()[0]?.init?.body)).variables).toEqual({ tweet_id: "100" });
  });

  it("with no script on the page, the client of the last observed mutation is used", async () => {
    const t = setup({ urls: [] });
    t.postActions.learnQueryId("FavoriteTweet", "observedQ", "x-web");
    await t.postActions.toggle("100", "like");
    expect(t.sent()[0]?.url).toBe("https://api.x.com/graphql/observedQ/FavoriteTweet");
  });

  it("learnQueryId checks the name against the client", async () => {
    const t = setup({ urls: [] });
    t.postActions.learnQueryId("likeButtonControlUnfavoriteMutation", "q1");
    t.postActions.learnQueryId("UnfavoriteTweet", "q2", "x-web");
    t.postActions.learnQueryId("constructor", "q3", "x-web");
    t.postActions.learnQueryId("FavoriteTweet", "bad id!", "x-web");
    expect((await t.postActions.toggle("100", "like")).ok).toBe(false);
    expect(t.sent()).toEqual([]);
  });
});

describe("x-web script scan", () => {
  it("removes duplicates and foreign URLs, and stops once the four ids are found", async () => {
    const later = Array.from({ length: 50 }, (_, i) => asset(100 + i));
    const t = setup({
      urls: [
        asset(1),
        asset(1),
        "https://example.com/a.js",
        `${ASSETS}a.css`,
        ACTIONS_URL,
        ...later,
      ],
    });
    await t.postActions.toggle("100", "like");
    const scanned = t.scanned();
    expect(scanned.slice(0, 2)).toEqual([asset(1), ACTIONS_URL]);
    expect(scanned.every((url) => url.startsWith(ASSETS) && url.endsWith(".js"))).toBe(true);
    // At most the files already in flight with it.
    expect(scanned.length).toBeLessThanOrEqual(8);
  });

  it("collects ids spread over several files", async () => {
    const files = Object.values(X_WEB_PARAMS);
    const t = setup({
      urls: files.map((_, i) => asset(i)),
      sources: Object.fromEntries(files.map((source, i) => [asset(i), source])),
    });
    await t.postActions.toggle("100", "like");
    expect(t.postActions.ready.value).toBe(true);
    expect(t.sent()[0]?.url).toBe(LIKE_URL);
  });

  it("reads at most 4 files at a time and SCAN_LIMIT files per scan", async () => {
    let active = 0;
    let peak = 0;
    const t = setup({
      urls: Array.from({ length: SCAN_LIMIT + 20 }, (_, i) => asset(i)),
      onScript: async () => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
      },
    });
    expect(SCAN_LIMIT).toBe(400);
    expect(await t.postActions.toggle("100", "like")).toMatchObject({ reason: "no-query-id" });
    expect(t.scanned()).toHaveLength(400);
    expect(peak).toBe(4);
    expect(t.sent()).toEqual([]);
  });

  it("does not read a file twice; the next press reads only files added since", async () => {
    const t = setup({ urls: [asset(1), asset(2)] });
    await t.postActions.toggle("100", "like");
    await t.postActions.toggle("100", "like");
    expect(t.scanned()).toEqual([asset(1), asset(2)]);
    t.urls.push(ACTIONS_URL);
    expect((await t.postActions.toggle("100", "like")).ok).toBe(true);
    expect(t.scanned()).toEqual([asset(1), asset(2), ACTIONS_URL]);
    expect(t.sent()).toHaveLength(1);
  });

  it("a file that failed to load is tried again on the next press only", async () => {
    let offline = true;
    const t = setup({
      urls: [ACTIONS_URL],
      onScript: () => {
        if (offline) {
          throw new TypeError("Failed to fetch");
        }
      },
    });
    expect(await t.postActions.toggle("100", "like")).toMatchObject({ reason: "no-query-id" });
    expect(t.scanned()).toHaveLength(1);
    offline = false;
    expect((await t.postActions.toggle("100", "like")).ok).toBe(true);
  });

  it("the start-up scan runs once after the delay and sends nothing", async () => {
    vi.useFakeTimers();
    const t = setup({ preloadDelayMs: 5000 });
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.postActions.ready.value).toBe(true);
    expect(t.sent()).toEqual([]);
  });

  it("no start-up scan while the feature is off, or after dispose", async () => {
    vi.useFakeTimers();
    const off = setup({ preloadDelayMs: 5000, enabled: false });
    const disposed = setup({ preloadDelayMs: 5000 });
    disposed.postActions.dispose();
    await vi.advanceTimersByTimeAsync(6000);
    expect([...off.calls, ...disposed.calls]).toEqual([]);
  });
});

describe("x-web cache", () => {
  it("stores each id with its script and reuses it without a scan, also at start-up", async () => {
    const { storage, value } = memoryStorage();
    await setup({ storage }).postActions.toggle("100", "like");
    expect(value()).toEqual({ entries: expect.arrayContaining(cacheOf(ACTIONS_URL).entries) });

    vi.useFakeTimers();
    const t = setup({ storage, preloadDelayMs: 5000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.postActions.ready.value).toBe(true);
    await t.postActions.toggle("100", "like");
    expect(t.calls.map((c) => c.url)).toEqual([LIKE_URL]);
  });

  it("becomes usable when its script is loaded later", async () => {
    const { storage } = memoryStorage(cacheOf(ACTIONS_URL));
    const t = setup({ storage, urls: [asset(1)] });
    expect(await t.postActions.toggle("100", "like")).toMatchObject({ reason: "no-query-id" });
    t.urls.push(ACTIONS_URL);
    expect((await t.postActions.toggle("100", "like")).ok).toBe(true);
    expect(t.scanned()).toEqual([asset(1)]);
  });

  it("is not wiped by an observed id that has no known script", async () => {
    const { storage, value } = memoryStorage(cacheOf(ACTIONS_URL));
    const t = setup({ storage, urls: [asset(1)] });
    t.postActions.learnQueryId("FavoriteTweet", "observedQ", "x-web");
    await Promise.resolve();
    expect(value()).toEqual(cacheOf(ACTIONS_URL));
  });

  it.each([
    ["the old form", { bundleUrl: LEGACY_URL, ids: { FavoriteTweet: "old" } }],
    ["the old form without a URL", { bundleUrl: "", ids: { FavoriteTweet: "old" } }],
    ["broken entries", { entries: [null, 1, { client: "x-web", operation: "FavoriteTweet" }] }],
    ["broken ids", { bundleUrl: 3, ids: "x" }],
    ["a string", "x"],
    ["null", null],
  ])("falls back to the scan with %s", async (_label, stored) => {
    const t = setup({ storage: memoryStorage(stored).storage });
    await t.postActions.toggle("100", "like");
    expect(t.sent().map((c) => c.url)).toEqual([LIKE_URL]);
  });
});

describe("script URLs on the page", () => {
  it("classifies by prefix", () => {
    expect(clientOfScript(ACTIONS_URL)).toBe("x-web");
    expect(clientOfScript(LEGACY_URL)).toBe("legacy");
    expect(clientOfScript(`${ASSETS}a.css`)).toBeNull();
    expect(clientOfScript("https://abs.twimg.com/x-web/other/a.js")).toBeNull();
    expect(clientOfScript(`https://example.com/?${ACTIONS_URL}`)).toBeNull();
  });

  it("collects scripts, preload links and resource entries without duplicates", () => {
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) =>
        selector.startsWith("script")
          ? [{ src: LEGACY_URL }, { src: asset(1) }, { src: "https://example.com/x.js" }]
          : [{ href: asset(1) }, { href: asset(2) }, { href: LEGACY_URL.replace("main", "other") }],
    });
    vi.stubGlobal("performance", {
      getEntriesByType: () => [{ name: asset(2) }, { name: asset(3) }, { name: `${ASSETS}a.css` }],
    });
    expect(pageScriptUrls()).toEqual([LEGACY_URL, asset(1), asset(2), asset(3)]);
  });

  it("returns [] without a DOM", () => {
    vi.stubGlobal("document", undefined);
    expect(pageScriptUrls()).toEqual([]);
  });
});
