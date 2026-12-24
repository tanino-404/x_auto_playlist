// The real navigation, store and collector pipeline together: which items the auto playlist
// holds after a page change. (With a fake navigation the order of reset and replay is not tested.)

import { effect } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCollectorPipeline } from "@/lib/collector/pipeline";
import { initI18n } from "@/lib/i18n";
import type { Navigation } from "@/lib/navigation";
import { createNavigation } from "@/lib/navigation";
import { createPostCache } from "@/lib/post-cache";
import { initStore } from "@/lib/store";
import { INTERCEPT_MESSAGE_TYPE } from "@/shared/messages";
import { loadFixture } from "../collector/fixtures";

const HOME = "https://x.com/home";
const LIKES = "https://x.com/i/history/likes";
const POST = "https://x.com/alice/status/1";
const LIKED_IDS = ["3_30001", "16_30002"];

const page = { href: HOME };
let navigationApi: EventTarget;
let navigation: Navigation | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  const area = () => ({ get: async () => ({}), set: vi.fn(async () => undefined) });
  vi.stubGlobal("chrome", {
    runtime: { id: "abc" },
    storage: { local: area(), session: area() },
  });
  page.href = HOME;
  navigationApi = new EventTarget();
  vi.stubGlobal("location", page);
  vi.stubGlobal("navigation", navigationApi);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("history", { pushState() {}, replaceState() {} });
});

afterEach(() => {
  navigation?.dispose();
  navigation = null;
  initI18n(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function goTo(url: string) {
  page.href = url;
  navigationApi.dispatchEvent(new Event("navigatesuccess"));
}

async function setup(url = HOME) {
  page.href = url;
  const store = await initStore();
  const nav = createNavigation({ store });
  navigation = nav;
  const postCache = createPostCache();
  const handle = createCollectorPipeline({ store, postCache, navigation: nav });
  return {
    store,
    postCache,
    nav,
    receive(operation: string, fixture: string, variables?: Record<string, unknown>) {
      const query =
        variables === undefined
          ? ""
          : `?variables=${encodeURIComponent(JSON.stringify(variables))}&features=%7B%7D`;
      handle({
        type: INTERCEPT_MESSAGE_TYPE,
        operation,
        url: `https://api.x.com/graphql/q/${operation}${query}`,
        status: 200,
        body: loadFixture(fixture),
        rateLimit: { remaining: 499, reset: 0 },
        receivedAt: Date.now(),
      });
    },
    autoIds: () => store.playlist.peek().auto.items.map((item) => item.id),
  };
}

describe("page change", () => {
  it("keeps the likes X fetched before the URL changed", async () => {
    const { receive, autoIds, store } = await setup();
    receive("likesQuery", "likes.json");
    expect(autoIds()).toEqual([]);
    goTo(LIKES);
    expect(autoIds()).toEqual(LIKED_IDS);
    expect(store.playlist.peek().auto.pageKey).toBe("likes:/i/history/likes");
  });

  it("keeps them when the click comes a minute after the hover", async () => {
    const { receive, autoIds } = await setup();
    receive("likesQuery", "likes.json");
    vi.advanceTimersByTime(60_000);
    goTo(LIKES);
    expect(autoIds()).toEqual(LIKED_IDS);
  });

  it("replaces the list of the previous page", async () => {
    const { receive, autoIds } = await setup();
    receive("HomeTimeline", "home-timeline.json");
    expect(autoIds()).toHaveLength(12);
    receive("likesQuery", "likes.json");
    goTo(LIKES);
    expect(autoIds()).toEqual(LIKED_IDS);
  });

  it("never shows effects the new list together with the old page", async () => {
    const { store, nav } = await setup();
    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(`${store.playlist.value.auto.pageKey} on ${nav.current.value.key}`);
    });
    goTo(LIKES);
    stop();
    expect(new Set(seen)).toEqual(
      new Set(["home:/home on home:/home", "likes:/i/history/likes on likes:/i/history/likes"]),
    );
  });

  it("restores the list on return even though X sends nothing", async () => {
    const { receive, autoIds } = await setup(LIKES);
    receive("likesQuery", "likes.json");
    goTo(POST);
    expect(autoIds()).toEqual([]);
    goTo(LIKES);
    expect(autoIds()).toEqual(LIKED_IDS);
  });

  it.each([true, false])(
    "restored items fetched again are not doubled (dedupe: %s)",
    async (dedupe) => {
      const { receive, autoIds, store } = await setup(LIKES);
      store.updateSettings({ dedupe });
      receive("likesQuery", "likes.json");
      goTo(POST);
      // Once through the replay buffer...
      receive("likesQuery", "likes.json");
      goTo(LIKES);
      expect(autoIds()).toEqual(LIKED_IDS);
      // ...and once more on the page.
      goTo(POST);
      goTo(LIKES);
      receive("likesQuery", "likes.json");
      expect(autoIds()).toEqual(LIKED_IDS);
    },
  );
});

/** Two pages of the same kind: [name, operation, page A, page B, variables of B's response]. */
const SAME_KIND: Array<[string, string, string, string, Record<string, unknown>]> = [
  [
    "profile",
    "UserOriginalsTimeline",
    "https://x.com/alice",
    "https://x.com/Bob",
    { screenName: "bob", count: 20 },
  ],
  [
    "profile tab",
    "UserTweets",
    "https://x.com/alice",
    "https://x.com/alice/all",
    { screenName: "alice" },
  ],
  [
    "profile order",
    "UserOriginalsTimeline",
    "https://x.com/alice",
    "https://x.com/alice?sort=popular",
    { screenName: "alice", sortByMostLiked: true },
  ],
  [
    "search",
    "SearchByRawQuery",
    "https://x.com/search?q=cats&src=typed_query",
    "https://x.com/search?q=cats%20and%20dogs",
    { rawQuery: "cats and dogs", product: "Top" },
  ],
  [
    "search tab",
    "SearchByRawQuery",
    "https://x.com/search?q=cats",
    "https://x.com/search?q=cats&f=live",
    { rawQuery: "cats", product: "Latest" },
  ],
  [
    "post",
    "TweetDetail",
    "https://x.com/alice/status/1",
    "https://x.com/bob/status/2",
    { focalTweetId: "2" },
  ],
];

describe.each(SAME_KIND)("same kind of page: %s", (_name, operation, a, b, variables) => {
  it("a prefetched response goes to its own page, not to the current one", async () => {
    const { receive, autoIds } = await setup(a);
    receive(operation, "likes.json", variables);
    expect(autoIds()).toEqual([]);
    vi.advanceTimersByTime(60_000);
    goTo(b);
    expect(autoIds()).toEqual(LIKED_IDS);
  });

  it("a response without variables goes to the current page, as before", async () => {
    const { receive, autoIds } = await setup(a);
    receive(operation, "likes.json");
    expect(autoIds()).toEqual(LIKED_IDS);
    goTo(b);
    expect(autoIds()).toEqual([]);
  });

  it("both lists come back on return", async () => {
    const { receive, autoIds } = await setup(a);
    receive(operation, "bookmarks.json");
    const listA = autoIds();
    expect(listA).toEqual(["7_20001"]);
    receive(operation, "likes.json", variables);
    expect(autoIds()).toEqual(listA);
    goTo(b);
    expect(autoIds()).toEqual(LIKED_IDS);
    goTo(a);
    expect(autoIds()).toEqual(listA);
    goTo(b);
    expect(autoIds()).toEqual(LIKED_IDS);
  });
});

/** X replaces the URL once the page has loaded; noticed through our history wrapper. */
function rewriteTo(url: string) {
  page.href = url;
  history.replaceState(null, "", url);
  vi.advanceTimersByTime(0);
}

describe("X rewrites the URL of the loaded page", () => {
  it.each([
    ["https://x.com/i/status/1", "https://x.com/alice/status/1"],
    ["https://x.com/ALICE/status/1", "https://x.com/alice/status/1"],
  ])("post %s → %s: the list stays and later replies are appended", async (from, to) => {
    const { receive, autoIds, nav } = await setup(from);
    receive("TweetDetail", "bookmarks.json", { focalTweetId: "1" });
    rewriteTo(to);
    expect(nav.current.peek().url).toBe(to);
    expect(autoIds()).toEqual(["7_20001"]);
    receive("TweetDetail", "likes.json", { focalTweetId: "1", cursor: "c" });
    expect(autoIds()).toEqual(["7_20001", ...LIKED_IDS]);
  });

  it("profile /alice → /Alice: the list stays and later posts are appended", async () => {
    const { receive, autoIds, nav } = await setup("https://x.com/alice");
    receive("UserOriginalsTimeline", "bookmarks.json", { screenName: "alice" });
    rewriteTo("https://x.com/Alice");
    expect(nav.current.peek().url).toBe("https://x.com/Alice");
    expect(autoIds()).toEqual(["7_20001"]);
    receive("UserOriginalsTimeline", "likes.json", { screenName: "Alice", cursor: "c" });
    expect(autoIds()).toEqual(["7_20001", ...LIKED_IDS]);
  });

  it.each([
    ["BookmarkTimeline", "https://x.com/i/bookmarks", "https://x.com/i/history"],
    ["likesQuery", "https://x.com/alice/likes", LIKES],
  ])("%s: %s → %s keeps the list", async (operation, from, to) => {
    const { receive, autoIds } = await setup(from);
    receive(operation, "likes.json");
    rewriteTo(to);
    expect(autoIds()).toEqual(LIKED_IDS);
  });
});

describe("same page", () => {
  it("post page: replies loaded later (cursor) are appended", async () => {
    const { receive, autoIds } = await setup(POST);
    receive("TweetDetail", "bookmarks.json", { focalTweetId: "1" });
    receive("TweetDetail", "likes.json", { focalTweetId: "1", cursor: "c", referrer: "tweet" });
    expect(autoIds()).toEqual(["7_20001", ...LIKED_IDS]);
  });

  it("the post cache gets every response, also one for another page", async () => {
    const { receive, postCache } = await setup(POST);
    receive("TweetDetail", "likes.json", { focalTweetId: "2" });
    expect(postCache.get("3001")).not.toBeNull();
    expect(postCache.get("3001")?.items).toHaveLength(1);
  });
});
