// GraphQL results embedded in the HTML by X's server ($_TSR.router.dehydratedData).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCollectorPipeline } from "@/lib/collector/pipeline";
import { initI18n } from "@/lib/i18n";
import { announceReceiverReady, listenInterceptedResponses } from "@/lib/interceptor/listen";
import { serverRequestUrl, watchServerData } from "@/lib/interceptor/server-data";
import type { Navigation } from "@/lib/navigation";
import { createNavigation } from "@/lib/navigation";
import { createPostCache } from "@/lib/post-cache";
import { initStore } from "@/lib/store";
import { loadFixture } from "../collector/fixtures";
import { FakeWindow, settle } from "./fake-window";

const LIKES_KEY = 'abc{"count":20,"userId":"1"}';
const LIKES_URL = `https://api.x.com/graphql/abc/likesQuery?variables=${encodeURIComponent('{"count":20,"userId":"1"}')}`;

const started = (name = "likesQuery", key = LIKES_KEY, requestId: unknown = 1) => ({
  kind: 0,
  key,
  name,
  requestId,
});
const completed = (body: unknown = { data: 1 }, key = LIKES_KEY, requestId: unknown = 1) => ({
  kind: 1,
  key,
  requestId,
  result: { kind: 0, value: JSON.stringify(body) },
});

/** A stream the test feeds, like the one X's inline scripts fill while the HTML arrives. */
function openStream() {
  let controller: ReadableStreamDefaultController<unknown> | undefined;
  const cancelled = vi.fn();
  const stream = new ReadableStream<unknown>({
    start(c) {
      controller = c;
    },
    cancel: cancelled,
  });
  return {
    stream,
    cancelled,
    push: (...messages: unknown[]) => {
      for (const message of messages) {
        controller?.enqueue(message);
      }
    },
    close: () => controller?.close(),
    fail: () => controller?.error(new Error("connection lost")),
  };
}

function streamOf(...messages: unknown[]) {
  const source = openStream();
  source.push(...messages);
  source.close();
  return source.stream;
}

interface Bootstrap {
  h(): void;
  buffer: unknown[];
  router?: unknown;
}
type Page = { $_TSR?: Bootstrap };

let win: FakeWindow;
const page = () => win as unknown as Page;

/** What X's inline scripts do. */
function bootstrap(dehydratedData: unknown) {
  page().$_TSR = { h() {}, buffer: [] };
  const tsr = page().$_TSR as Bootstrap;
  const router = { manifest: {}, matches: [], dehydratedData };
  tsr.router = router;
  return router;
}

async function readAll(stream: unknown): Promise<unknown[]> {
  const messages: unknown[] = [];
  const reader = (stream as ReadableStream<unknown>).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return messages;
    }
    messages.push(value);
  }
}

beforeEach(() => {
  win = new FakeWindow();
  vi.stubGlobal("window", win);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("serverRequestUrl", () => {
  it.each([
    ["likesQuery", LIKES_KEY, LIKES_URL],
    ["likesQuery", "a-b_1", "https://api.x.com/graphql/a-b_1/likesQuery"],
    ["Viewer", LIKES_KEY, null],
    ["likesQuery/x", LIKES_KEY, null],
    ["likesQuery", '{"count":20}', null],
    ["likesQuery", 'a/b{"count":20}', null],
    ["likesQuery", "", null],
  ])("%s %s → %s", (name, key, url) => {
    expect(serverRequestUrl(name, key)).toBe(url);
  });
});

describe("watchServerData", () => {
  let onResponse: ReturnType<typeof vi.fn<(op: string, url: string, body: unknown) => void>>;

  beforeEach(() => {
    onResponse = vi.fn();
    watchServerData(onResponse);
  });

  it.each([
    ["started early, completed in the stream", [started()], [completed()]],
    ["both early", [started(), completed()], []],
    ["both in the stream", [], [started(), completed()]],
  ])("reports a result once: %s", async (_name, before, streamed) => {
    bootstrap({
      messagesBeforeDehydration: before,
      graphqlRequestStream: streamOf(...streamed),
    });
    await settle();
    expect(onResponse.mock.calls).toEqual([["likesQuery", LIKES_URL, { data: 1 }]]);
  });

  it("matches interleaved requests by id and reports a repeated completion once", async () => {
    const otherKey = 'def{"screenName":"alice"}';
    bootstrap({
      messagesBeforeDehydration: [started(), started("UserTweets", otherKey, 2)],
      graphqlRequestStream: streamOf(
        completed({ data: "b" }, otherKey, 2),
        completed({ data: "a" }),
        completed({ data: "a" }),
      ),
    });
    await settle();
    expect(onResponse.mock.calls.map(([name, , body]) => [name, body])).toEqual([
      ["UserTweets", { data: "b" }],
      ["likesQuery", { data: "a" }],
    ]);
  });

  it("reports early results even without a stream, and handles data that is already there", () => {
    bootstrap({ messagesBeforeDehydration: [started(), completed()] });
    expect(onResponse).toHaveBeenCalledTimes(1);
    const late = vi.fn();
    watchServerData(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("X reads every message, the same objects in the same order", async () => {
    const before = [started()];
    const messages = [
      completed(),
      started("Viewer", "v{}", 2),
      { kind: 9 },
      completed({}, "v{}", 2),
    ];
    const snapshot = structuredClone(messages);
    const data = {
      messagesBeforeDehydration: before,
      graphqlRequestStream: streamOf(...messages),
    };
    bootstrap(data);
    await settle();
    expect(data.messagesBeforeDehydration).toBe(before);
    expect(data.graphqlRequestStream.locked).toBe(false);
    const read = await readAll(data.graphqlRequestStream);
    expect(read).toEqual(snapshot);
    read.forEach((message, i) => {
      expect(message).toBe(messages[i]);
    });
  });

  it("goes on when X cancels its stream", async () => {
    const source = openStream();
    const data = { messagesBeforeDehydration: [started()], graphqlRequestStream: source.stream };
    bootstrap(data);
    const cancelled = data.graphqlRequestStream.getReader().cancel();
    await settle();
    source.push(completed());
    await settle();
    expect(onResponse).toHaveBeenCalledTimes(1);
    source.close();
    await expect(cancelled).resolves.toBeUndefined();
  });

  it("X receives messages as they come while the stream is open", async () => {
    const source = openStream();
    const data = { messagesBeforeDehydration: [], graphqlRequestStream: source.stream };
    bootstrap(data);
    const reader = data.graphqlRequestStream.getReader();
    source.push(started());
    expect((await reader.read()).value).toEqual(started());
    source.push(completed());
    expect((await reader.read()).value).toEqual(completed());
    source.close();
    expect((await reader.read()).done).toBe(true);
  });

  it("a failing stream fails for X only, without an unhandled rejection", async () => {
    const source = openStream();
    const data = { messagesBeforeDehydration: [started()], graphqlRequestStream: source.stream };
    bootstrap(data);
    source.fail();
    await settle();
    await expect(readAll(data.graphqlRequestStream)).rejects.toThrow("connection lost");
    expect(onResponse).not.toHaveBeenCalled();
  });

  it("a throwing handler does not stop the others or reach X", async () => {
    onResponse.mockImplementationOnce(() => {
      throw new Error("ours");
    });
    const messages = [started(), completed(), started(undefined, undefined, 2)];
    expect(() =>
      bootstrap({
        messagesBeforeDehydration: messages,
        graphqlRequestStream: streamOf(completed(undefined, undefined, 2)),
      }),
    ).not.toThrow();
    await settle();
    expect(onResponse).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["failed", [started(), { ...completed(), result: { kind: 1, error: {} } }]],
    ["no result", [started(), { kind: 1, key: LIKES_KEY, requestId: 1 }]],
    ["result that is not text", [started(), { ...completed(), result: { kind: 0, value: {} } }]],
    ["broken JSON", [started(), { ...completed(), result: { kind: 0, value: "{" } }]],
    ["JSON that is no object", [started(), completed(5)]],
    ["operation we do not collect", [started("Viewer"), completed()]],
    ["completion without a start", [completed()]],
    ["other request id", [started(), completed(undefined, undefined, 2)]],
    ["unknown shapes", [null, 5, "x", [], {}, { kind: 7 }, { kind: 0, requestId: 1 }, completed()]],
  ])("ignores: %s", async (_name, messages) => {
    const snapshot = structuredClone(messages);
    const data = {
      messagesBeforeDehydration: messages,
      graphqlRequestStream: streamOf(...messages),
    };
    bootstrap(data);
    await settle();
    expect(onResponse).not.toHaveBeenCalled();
    expect(messages).toEqual(snapshot);
    expect(await readAll(data.graphqlRequestStream)).toEqual(snapshot);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["text", "x"],
    ["other keys", { something: 1 }],
    ["wrong types", { messagesBeforeDehydration: {}, graphqlRequestStream: { tee: 1 } }],
  ])("leaves dehydratedData alone: %s", (_name, dehydratedData) => {
    const before = structuredClone(dehydratedData);
    expect(bootstrap(dehydratedData).dehydratedData).toEqual(before);
    expect(onResponse).not.toHaveBeenCalled();
  });

  it("leaves a stream alone that is locked or cannot be replaced", async () => {
    const locked = streamOf(started(), completed());
    const reader = locked.getReader();
    const lockedData = { graphqlRequestStream: locked };
    bootstrap(lockedData);
    expect(lockedData.graphqlRequestStream).toBe(locked);
    expect((await reader.read()).value).toEqual(started());

    win = new FakeWindow();
    vi.stubGlobal("window", win);
    watchServerData(onResponse);
    const fixed = streamOf(started(), completed());
    const frozen = Object.freeze({ messagesBeforeDehydration: [], graphqlRequestStream: fixed });
    bootstrap(frozen);
    expect(frozen.graphqlRequestStream).toBe(fixed);
    expect(fixed.locked).toBe(false);
    expect(await readAll(fixed)).toHaveLength(2);
    expect(onResponse).not.toHaveBeenCalled();
  });
});

describe("X's own properties", () => {
  const plain = { configurable: true, enumerable: true, writable: true };

  beforeEach(() => watchServerData(() => undefined));

  it("look unassigned before the assignment", () => {
    expect(page().$_TSR).toBeUndefined();
    expect(Object.keys(win)).not.toContain("$_TSR");
    page().$_TSR = { h() {}, buffer: [] };
    expect(page().$_TSR?.router).toBeUndefined();
    expect(Object.keys(page().$_TSR ?? {})).toEqual(["h", "buffer"]);
  });

  it("are ordinary ones after it and can be changed and deleted", () => {
    const value: Bootstrap = { h() {}, buffer: [] };
    page().$_TSR = value;
    expect(Object.getOwnPropertyDescriptor(win, "$_TSR")).toEqual({ ...plain, value });
    const router = { dehydratedData: undefined };
    value.router = router;
    expect(Object.getOwnPropertyDescriptor(value, "router")).toEqual({ ...plain, value: router });
    expect(Object.keys(value)).toEqual(["h", "buffer", "router"]);

    value.router = "again";
    expect(value.router).toBe("again");
    expect(delete value.router).toBe(true);
    expect("router" in value).toBe(false);
    expect(delete page().$_TSR).toBe(true);
    expect("$_TSR" in win).toBe(false);
  });

  it("can be deleted before the assignment, too", () => {
    expect(delete page().$_TSR).toBe(true);
    expect("$_TSR" in win).toBe(false);
  });

  it.each([[undefined], [null], [5], [Object.freeze({ h() {}, buffer: [] })]])(
    "unexpected value %s is stored as it is",
    (value) => {
      const target = page() as { $_TSR?: unknown };
      expect(() => {
        target.$_TSR = value;
      }).not.toThrow();
      expect(target.$_TSR).toBe(value);
    },
  );
});

describe("page reload with embedded results", () => {
  let navigation: Navigation | null = null;
  const fetched = new Map<string, unknown>();

  beforeEach(async () => {
    vi.stubGlobal("history", { pushState() {}, replaceState() {} });
    vi.stubGlobal(
      "XMLHttpRequest",
      class extends EventTarget {
        open() {}
        send() {}
      },
    );
    Object.assign(win, {
      fetch: async (url: string) => {
        const response = new Response(JSON.stringify(fetched.get(url)));
        Object.defineProperty(response, "url", { value: url });
        return response;
      },
    });
    const area = { get: async () => ({}), set: async () => undefined };
    vi.stubGlobal("chrome", { runtime: { id: "abc" }, storage: { local: area, session: area } });
    vi.resetModules();
    const { installInterceptor } = await import("@/lib/interceptor");
    installInterceptor();
  });

  afterEach(() => {
    navigation?.dispose();
    navigation = null;
    initI18n(null);
  });

  /** The page scripts run first, then the content script (src/entrypoints/x.content.ts). */
  async function open(url: string, name: string, variables: object, fixture: string) {
    vi.stubGlobal("location", { origin: "https://x.com", href: url });
    const key = `abc${JSON.stringify(variables)}`;
    const source = openStream();
    bootstrap({
      messagesBeforeDehydration: [started(name, key)],
      graphqlRequestStream: source.stream,
    });
    source.push(completed(loadFixture(fixture), key));
    source.close();
    await settle();

    const store = await initStore();
    const postCache = createPostCache();
    navigation = createNavigation({ store });
    listenInterceptedResponses(createCollectorPipeline({ store, postCache, navigation }));
    announceReceiverReady();
    await settle();
    return { store, postCache, ids: () => store.playlist.peek().auto.items.map((i) => i.id) };
  }

  const PROFILE_IDS = ["7_50001", "7_50021", "7_50022", "3_50041", "7_50051"];

  it.each([
    [
      "https://x.com/i/history/likes",
      "likesQuery",
      { count: 20, userId: "1" },
      "likes.json",
      ["3_30001", "16_30002"],
    ],
    ["https://x.com/i/history", "BookmarkTimeline", { count: 20 }, "bookmarks.json", ["7_20001"]],
    [
      "https://x.com/alice",
      "UserOriginalsTimeline",
      { count: 20, screenName: "alice" },
      "user-originals-timeline.json",
      PROFILE_IDS,
    ],
  ])(
    "%s: the first posts are listed and cached",
    async (url, name, variables, fixture, expected) => {
      const { store, postCache, ids } = await open(url, name, variables, fixture);
      expect(ids()).toEqual(expected);
      for (const item of store.playlist.peek().auto.items) {
        expect(postCache.get(item.postId)?.items.length).toBeGreaterThan(0);
      }
      // No headers came with it: "unknown", not "used up".
      expect(store.rateLimit.peek()).toEqual({ remaining: null, reset: null, limitedUntil: null });
      expect(store.collectorStatus.peek()).toBe("ok");
    },
  );

  it("another user's posts are cached but not listed", async () => {
    const { postCache, ids } = await open(
      "https://x.com/bob",
      "UserOriginalsTimeline",
      { count: 20, screenName: "alice" },
      "user-originals-timeline.json",
    );
    expect(ids()).toEqual([]);
    expect(postCache.size()).toBeGreaterThan(0);
  });

  it("the same posts requested later are not listed twice", async () => {
    const { ids } = await open(
      "https://x.com/i/history/likes",
      "likesQuery",
      { count: 20, userId: "1" },
      "likes.json",
    );
    fetched.set(LIKES_URL, loadFixture("likes.json"));
    await window.fetch(LIKES_URL);
    await settle();
    expect(win.posted.filter((m) => (m as { operation?: string }).operation)).toHaveLength(2);
    expect(ids()).toEqual(["3_30001", "16_30002"]);
  });
});
