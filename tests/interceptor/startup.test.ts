// What the interceptor sees before the ISOLATED world listens must reach it afterwards.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCollectorPipeline } from "@/lib/collector/pipeline";
import { initI18n } from "@/lib/i18n";
import {
  announceReceiverReady,
  listenInterceptedResponses,
  listenObservedMutations,
} from "@/lib/interceptor/listen";
import type { Navigation } from "@/lib/navigation";
import { createNavigation } from "@/lib/navigation";
import { createPostCache } from "@/lib/post-cache";
import { initStore } from "@/lib/store";
import type { InterceptedResponse, ObservedMutation } from "@/shared/messages";
import { INTERCEPT_MESSAGE_TYPE, RECEIVER_READY_MESSAGE_TYPE } from "@/shared/messages";
import { loadFixture } from "../collector/fixtures";
import { FakeWindow, settle } from "./fake-window";

const NOW = 1_790_000_000_000;
const apiUrl = (operation: string, tag = "") =>
  `https://api.x.com/graphql/q1/${operation}?variables=%7B%22n%22%3A%22${tag}%22%7D`;

class FetchWindow extends FakeWindow {
  fetch = vi.fn(async (input: string | URL) => {
    const response = new Response(JSON.stringify(bodies.get(String(input)) ?? {}), {
      headers: { "x-rate-limit-remaining": "42" },
    });
    Object.defineProperty(response, "url", { value: String(input) });
    return response;
  });
}

class FakeXhr extends EventTarget {
  status = 200;
  responseType = "json";
  responseURL = "";
  response: unknown = null;

  open(_method: string, url: string) {
    this.responseURL = url;
  }

  send() {
    this.response = bodies.get(this.responseURL) ?? {};
    this.dispatchEvent(new Event("load"));
  }

  getResponseHeader() {
    return null;
  }
}

const bodies = new Map<string, unknown>();
let win: FetchWindow;
let navigation: Navigation | null = null;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "setInterval", "clearInterval"] });
  bodies.clear();
  win = new FetchWindow();
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", { origin: "https://x.com", href: "https://x.com/home" });
  vi.stubGlobal("history", { pushState() {}, replaceState() {} });
  vi.stubGlobal("XMLHttpRequest", class extends FakeXhr {});
  await install();
});

afterEach(() => {
  navigation?.dispose();
  navigation = null;
  initI18n(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A new page load: fresh module state. */
async function install() {
  vi.resetModules();
  const interceptor = await import("@/lib/interceptor");
  interceptor.installInterceptor();
  return interceptor;
}

async function viaFetch(url: string) {
  await win.fetch(url);
  await settle();
}

async function viaXhr(url: string, method = "GET") {
  const xhr = new XMLHttpRequest();
  xhr.open(method, url);
  xhr.send();
  await settle();
  return xhr;
}

function listen() {
  const responses: InterceptedResponse[] = [];
  const mutations: ObservedMutation[] = [];
  listenInterceptedResponses((response) => responses.push(response));
  listenObservedMutations((mutation) => mutations.push(mutation));
  return { responses, mutations, urls: () => responses.map((response) => response.url) };
}

describe("before the receiver is ready", () => {
  it("keeps responses and hands them over once, in order (fetch and XHR)", async () => {
    const urls = ["a", "b", "c"].map((tag) => apiUrl("likesQuery", tag));
    const [a = "", b = "", c = ""] = urls;
    await viaFetch(a);
    vi.setSystemTime(NOW + 1000);
    await viaXhr(b);
    vi.setSystemTime(NOW + 2000);
    await viaFetch(c);
    expect(win.posted).toEqual([]);

    vi.setSystemTime(NOW + 9000);
    const received = listen();
    announceReceiverReady();
    await settle();
    expect(received.urls()).toEqual(urls);
    // The time of arrival, not of the hand-over.
    expect(received.responses.map((r) => r.receivedAt)).toEqual([NOW, NOW + 1000, NOW + 2000]);
    expect(received.responses[0]?.rateLimit.remaining).toBe(42);

    announceReceiverReady();
    await settle();
    expect(received.responses).toHaveLength(3);
  });

  it("keeps observed mutations in the same order", async () => {
    await viaXhr("https://x.com/i/api/graphql/idA/CreateBookmark", "POST");
    await viaFetch(apiUrl("likesQuery"));
    await viaFetch("https://api.x.com/graphql/idB/FavoriteTweet");
    expect(win.posted).toEqual([]);

    const received = listen();
    announceReceiverReady();
    await settle();
    expect(received.mutations).toEqual([
      expect.objectContaining({ operation: "CreateBookmark", queryId: "idA", client: "legacy" }),
      expect.objectContaining({ operation: "FavoriteTweet", queryId: "idB", client: "x-web" }),
    ]);
    const kinds = win.posted.map((message) => (message as { type: string }).type);
    expect(kinds[2]).toBe(INTERCEPT_MESSAGE_TYPE); // ready, mutation, response, mutation
    expect(kinds).toHaveLength(4);
  });

  it("keeps the first ones when there are too many", async () => {
    const { PENDING_LIMIT } = await import("@/lib/interceptor");
    expect(PENDING_LIMIT).toBe(30);
    const urls = Array.from({ length: PENDING_LIMIT + 5 }, (_, i) => apiUrl("likesQuery", `${i}`));
    for (const url of urls) {
      await viaFetch(url);
    }
    const received = listen();
    announceReceiverReady();
    await settle();
    expect(received.urls()).toEqual(urls.slice(0, PENDING_LIMIT));
  });

  it("keeps the body as it arrived even if X changes its object later", async () => {
    const url = apiUrl("likesQuery");
    const body = { data: { value: "original" } };
    bodies.set(url, body);
    await viaXhr(url);
    body.data.value = "changed by X";
    const received = listen();
    announceReceiverReady();
    await settle();
    expect(received.responses[0]?.body).toEqual({ data: { value: "original" } });
  });

  it("one message that cannot be kept or posted does not stop the others", async () => {
    const [a = "", b = "", c = ""] = ["a", "b", "c"].map((tag) => apiUrl("likesQuery", tag));
    bodies.set(a, { notCloneable: () => undefined });
    await viaXhr(a);
    await viaFetch(b);
    await viaFetch(c);
    const received = listen();
    const post = win.postMessage.bind(win);
    vi.spyOn(win, "postMessage").mockImplementation((data) => {
      if ((data as { url?: string }).url === b) {
        throw new Error("DataCloneError");
      }
      post(data);
    });
    announceReceiverReady();
    await settle();
    expect(received.urls()).toEqual([c]);
  });

  it("ignores a ready message from another window and unrelated messages", async () => {
    await viaFetch(apiUrl("likesQuery"));
    win.receive({ type: RECEIVER_READY_MESSAGE_TYPE }, new EventTarget());
    win.receive({ type: RECEIVER_READY_MESSAGE_TYPE }, null);
    win.receive({ type: "other" }, win);
    win.receive(null, win);
    await settle();
    expect(win.posted).toEqual([]);
  });
});

describe("once the receiver is ready", () => {
  it("forwards at once, without duplicates, and stops waiting", async () => {
    const remove = vi.spyOn(win, "removeEventListener");
    const received = listen();
    announceReceiverReady();
    await settle();
    expect(remove).toHaveBeenCalledTimes(1);

    await viaFetch(apiUrl("likesQuery", "a"));
    expect(received.responses).toHaveLength(1);
    await viaXhr(apiUrl("likesQuery", "b"));
    expect(received.responses).toHaveLength(2);
    await viaFetch("https://api.x.com/graphql/idB/FavoriteTweet");
    expect(received.mutations).toHaveLength(1);
  });

  it("a second install changes nothing", async () => {
    await install();
    await viaFetch(apiUrl("likesQuery"));
    const received = listen();
    announceReceiverReady();
    await settle();
    expect(received.responses).toHaveLength(1);
  });
});

it("X gets its own response untouched", async () => {
  const url = apiUrl("likesQuery");
  bodies.set(url, { data: 1 });
  const response = await win.fetch(url);
  expect(await response.json()).toEqual({ data: 1 });
  expect((await viaXhr(url)).response).toBe(bodies.get(url));
});

describe("page reload: the first response arrives before the content script starts", () => {
  it.each([
    ["https://x.com/i/history/likes", "likesQuery", "likes.json", ["3_30001", "16_30002"], "3001"],
    ["https://x.com/i/history", "BookmarkTimeline", "bookmarks.json", ["7_20001"], "2001"],
  ])("%s", async (pageUrl, operation, fixture, expectedIds, postId) => {
    location.href = pageUrl;
    const url = apiUrl(operation);
    bodies.set(url, loadFixture(fixture));
    await viaFetch(url);

    // The same order as src/entrypoints/x.content.ts.
    const area = { get: async () => ({}), set: async () => undefined };
    vi.stubGlobal("chrome", { runtime: { id: "abc" }, storage: { local: area, session: area } });
    const store = await initStore();
    const postCache = createPostCache();
    navigation = createNavigation({ store });
    listenInterceptedResponses(createCollectorPipeline({ store, postCache, navigation }));
    announceReceiverReady();
    await settle();

    expect(store.playlist.peek().auto.items.map((item) => item.id)).toEqual(expectedIds);
    expect(postCache.get(postId)?.items.length).toBeGreaterThan(0);
  });
});
