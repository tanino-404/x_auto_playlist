import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "@/lib/i18n";
import type { Store } from "@/lib/store";
import { initStore } from "@/lib/store";
import {
  AUTO_MEMORY_MAX_PAGES,
  AUTO_MEMORY_TTL_MS,
  countCopies,
  createAutoMemory,
  dropRestoredCopies,
} from "@/lib/store/auto-memory";
import type { MediaKind, PlaylistItem } from "@/shared/types";

function makeItem(id: string, kind: MediaKind = "video", postId = id): PlaylistItem {
  return {
    id,
    kind,
    postId,
    postUrl: `https://x.com/u/status/${postId}`,
    author: { name: "u", screenName: "u", avatarUrl: "" },
    text: "",
    thumbnailUrl: "",
    sources: [],
    playable: true,
    addedAt: 0,
  };
}

const ids = (items: readonly PlaylistItem[]) => items.map((item) => item.id);

describe("createAutoMemory", () => {
  it("returns a kept list once", () => {
    const memory = createAutoMemory();
    memory.remember("a", [makeItem("1")], 0);
    expect(ids(memory.take("a", 0))).toEqual(["1"]);
    expect(memory.take("a", 0)).toEqual([]);
    expect(memory.take("unknown", 0)).toEqual([]);
  });

  it(`keeps ${AUTO_MEMORY_MAX_PAGES} pages, dropping the one left longest ago`, () => {
    expect(AUTO_MEMORY_MAX_PAGES).toBe(10);
    const memory = createAutoMemory();
    for (let i = 0; i < 10; i++) {
      memory.remember(`p${i}`, [makeItem(`${i}`)], i);
    }
    memory.remember("p0", [makeItem("0b")], 10); // left again: now the newest
    memory.remember("p10", [makeItem("10")], 11);
    expect(memory.take("p1", 12)).toEqual([]);
    expect(ids(memory.take("p0", 12))).toEqual(["0b"]);
    expect(ids(memory.take("p2", 12))).toEqual(["2"]);
    expect(ids(memory.take("p10", 12))).toEqual(["10"]);
  });

  it("expires after 30 minutes", () => {
    expect(AUTO_MEMORY_TTL_MS).toBe(1_800_000);
    const memory = createAutoMemory();
    memory.remember("a", [makeItem("1")], 0);
    memory.remember("b", [makeItem("2")], 1);
    expect(memory.take("a", AUTO_MEMORY_TTL_MS + 1)).toEqual([]);
    expect(ids(memory.take("b", AUTO_MEMORY_TTL_MS + 1))).toEqual(["2"]);
  });

  it("an empty list forgets the page", () => {
    const memory = createAutoMemory();
    memory.remember("a", [makeItem("1")], 0);
    memory.remember("a", [], 1);
    expect(memory.take("a", 1)).toEqual([]);
  });
});

describe("dropRestoredCopies", () => {
  it("cancels as many incoming copies as were restored and keeps the rest", () => {
    const list = [makeItem("1"), makeItem("1"), makeItem("2")];
    const restored = countCopies(list);
    const incoming = [makeItem("1"), makeItem("1"), makeItem("1"), makeItem("3")];
    expect(ids(dropRestoredCopies(list, incoming, restored))).toEqual(["1", "3"]);
    expect(ids(dropRestoredCopies(list, [makeItem("2")], restored))).toEqual([]);
    expect(ids(dropRestoredCopies(list, [makeItem("2")], restored))).toEqual(["2"]);
  });

  it("keeps the same media posted by another post", () => {
    const list = [makeItem("1", "video", "p1")];
    const incoming = [makeItem("1", "video", "p2")];
    expect(dropRestoredCopies(list, incoming, countCopies(list))).toEqual(incoming);
  });

  it("does not hold back an item that was removed after the restore", () => {
    const restored = countCopies([makeItem("1")]);
    expect(ids(dropRestoredCopies([], [makeItem("1")], restored))).toEqual(["1"]);
  });
});

describe("resetAutoPlaylist", () => {
  let store: Store;
  let localSet: ReturnType<typeof vi.fn>;
  let sessionSet: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.useFakeTimers();
    localSet = vi.fn(async () => undefined);
    sessionSet = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", {
      runtime: { id: "abc" },
      storage: {
        local: { get: async () => ({}), set: localSet },
        session: { get: async () => ({}), set: sessionSet },
      },
    });
    store = await initStore();
    store.resetAutoPlaylist("A");
  });

  afterEach(() => {
    initI18n(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const autoIds = () => ids(store.playlist.peek().auto.items);
  const add = (...items: PlaylistItem[]) => store.addItems(items, "auto");

  it("shows an empty list on a new page and the old one on return, without saving it", async () => {
    add(makeItem("1"), makeItem("2"));
    store.resetAutoPlaylist("B");
    expect(store.playlist.peek().auto).toEqual({ pageKey: "B", items: [] });
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual(["1", "2"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(localSet).not.toHaveBeenCalled();
    expect(sessionSet).not.toHaveBeenCalled();
  });

  it("restores the list as it was on leaving, in order, and appends what comes later", () => {
    add(makeItem("1"), makeItem("2"), makeItem("3"));
    store.removeItem("2");
    store.resetAutoPlaylist("B");
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual(["1", "3"]);
    add(makeItem("0"), makeItem("1"));
    expect(autoIds()).toEqual(["1", "3", "0"]);
  });

  it("does not bring back a list the user emptied", () => {
    add(makeItem("1"));
    store.resetAutoPlaylist("B");
    store.resetAutoPlaylist("A");
    store.clearPlaylist();
    store.resetAutoPlaylist("B");
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual([]);
  });

  it("forgets the list after 30 minutes", () => {
    add(makeItem("1"));
    store.resetAutoPlaylist("B");
    vi.advanceTimersByTime(AUTO_MEMORY_TTL_MS + 1);
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual([]);
  });

  it("dedupe off: ordinary duplicates are still added, on a restored page too", () => {
    store.updateSettings({ dedupe: false });
    add(makeItem("1"));
    add(makeItem("1"));
    expect(autoIds()).toEqual(["1", "1"]);
    store.resetAutoPlaylist("B");
    store.resetAutoPlaylist("A");
    add(makeItem("1"), makeItem("1"));
    expect(autoIds()).toEqual(["1", "1"]);
    add(makeItem("1"));
    expect(autoIds()).toEqual(["1", "1", "1"]);
  });

  it("dedupe off: what was restored on one page does not affect the next page", () => {
    store.updateSettings({ dedupe: false });
    add(makeItem("1"));
    store.resetAutoPlaylist("B");
    store.resetAutoPlaylist("A");
    store.resetAutoPlaylist("C");
    add(makeItem("1"));
    add(makeItem("1"));
    expect(autoIds()).toEqual(["1", "1"]);
  });

  it("applies post flag changes to kept lists", () => {
    add(makeItem("1"), makeItem("2"));
    store.resetAutoPlaylist("B");
    store.setPostFlags("1", { favorited: true });
    store.resetAutoPlaylist("A");
    const [first, second] = store.playlist.peek().auto.items;
    expect(first?.post).toEqual({ favorited: true, bookmarked: false, retweeted: false });
    expect(second?.post).toBeUndefined();
  });

  it("leaves out images when includeImages is off", () => {
    add(makeItem("1", "photo"), makeItem("2"), makeItem("3", "gif"));
    store.resetAutoPlaylist("B");
    store.updateSettings({ includeImages: false });
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual(["2", "3"]);
  });

  it('playedHandling "remove": leaves out what was played, except the playing item', () => {
    store.updateSettings({ playedHandling: "remove" });
    add(makeItem("1"), makeItem("2"), makeItem("3"));
    store.updatePlayback({ currentId: "1", playedIds: ["1"] });
    store.resetAutoPlaylist("B");
    add(makeItem("9"));
    store.updatePlayback({ currentId: "9", playedIds: ["1", "9"] });
    store.resetAutoPlaylist("A");
    expect(autoIds()).toEqual(["2", "3"]);
    expect(store.currentItem.value?.id).toBe("9");
  });

  it("the playing item is detached on leaving and an ordinary one again on return", () => {
    add(makeItem("1"), makeItem("2"));
    store.updatePlayback({ currentId: "1", status: "playing" });
    store.resetAutoPlaylist("B");
    expect(store.visibleItems.value).toEqual([]);
    expect(store.currentItem.value?.id).toBe("1");
    store.resetAutoPlaylist("A");
    expect(store.currentItem.value).toBe(store.visibleItems.value[0]);
    expect(store.playback.peek()).toMatchObject({ currentId: "1", status: "playing" });
    // Removing it ends it, as for any item in the list; the detached copy must not linger.
    store.removeItem("1");
    expect(store.currentItem.value).toBeNull();
  });

  it("clears the selection on leaving unless the manual list has the item", () => {
    add(makeItem("1"), makeItem("2"));
    store.select("1");
    store.resetAutoPlaylist("B");
    expect(store.playback.peek().selectedId).toBeNull();
    store.resetAutoPlaylist("A");
    expect(store.playback.peek().selectedId).toBeNull();
    store.addItems([makeItem("2")], "manual");
    store.select("2");
    store.resetAutoPlaylist("B");
    expect(store.playback.peek().selectedId).toBe("2");
  });
});
