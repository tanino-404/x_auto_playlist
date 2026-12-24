import { describe, expect, it } from "vitest";
import { getPageInfo, isOverlayUrl } from "@/lib/navigation";

describe("getPageInfo", () => {
  it.each([
    ["https://x.com/home", "home", "home:/home"],
    ["https://x.com/home/", "home", "home:/home"],
    ["https://x.com/i/bookmarks", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history/", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history?foo=bar", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history/bookmarks", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history/bookmarks/", "bookmarks", "bookmarks:/i/bookmarks"],
    ["https://x.com/i/history/likes", "likes", "likes:/i/history/likes"],
    ["https://x.com/i/history/likes/", "likes", "likes:/i/history/likes"],
    ["https://x.com/i/history/likes?foo=bar", "likes", "likes:/i/history/likes"],
    ["https://x.com/i/history/unknown", "other", "other:/i/history/unknown"],
    ["https://x.com/alice/likes", "likes", "likes:/i/history/likes"],
    ["https://x.com/alice/media", "user-media", "user-media:/alice/media"],
    ["https://x.com/search", "search", "search:/search"],
    ["https://x.com/search?q=&src=typed_query", "search", "search:/search"],
    ["https://x.com/search?q=cats&src=typed_query", "search", "search:/search?q=cats"],
    [
      "https://x.com/search?lf=on&f=live&q=a%20b&pf=on&sort=x&vertical=y",
      "search",
      "search:/search?q=a+b&f=live&pf=on&lf=on",
    ],
    ["https://x.com/alice?s=20&sort=popular", "user-posts", "user-posts:/alice?sort=popular"],
    ["https://x.com/alice/media?q=cats", "user-media", "user-media:/alice/media"],
    ["https://x.com/alice/all", "user-posts", "user-posts:/alice/all"],
    ["https://x.com/alice/all?sort=popular", "user-posts", "user-posts:/alice/all?sort=popular"],
    ["https://x.com/alice/all/x", "other", "other:/alice/all/x"],
    ["https://x.com/i/all", "other", "other:/i/all"],
    ["https://x.com/home/all", "other", "other:/home/all"],
    ["https://x.com/notifications/all", "other", "other:/notifications/all"],
    ["https://x.com/home?sort=popular&q=a", "home", "home:/home"],
    ["https://x.com/i/history/likes?sort=popular&q=a", "likes", "likes:/i/history/likes"],
    ["https://x.com/alice/status/123?q=a&sort=popular", "status", "status:123"],
    ["https://x.com/alice/status/123", "status", "status:123"],
    ["https://x.com/alice/status/123/photo/1", "status", "status:123"],
    ["https://x.com/alice", "user-posts", "user-posts:/alice"],
    ["https://x.com/alice/", "user-posts", "user-posts:/alice"],
    ["https://x.com/alice?s=20", "user-posts", "user-posts:/alice"],
    ["https://x.com/Alice_99", "user-posts", "user-posts:/alice_99"],
    ["https://x.com/alice/with_replies", "user-replies", "user-replies:/alice/with_replies"],
    ["https://x.com/alice/reposts", "user-reposts", "user-reposts:/alice/reposts"],
    ["https://x.com/alice/retweets", "other", "other:/alice/retweets"],
    ["https://x.com/alice/highlights", "other", "other:/alice/highlights"],
    ["https://x.com/alice/with_replies/x", "other", "other:/alice/with_replies/x"],
    ["https://x.com/explore", "other", "other:/explore"],
    ["https://x.com/notifications", "other", "other:/notifications"],
    ["https://x.com/messages", "other", "other:/messages"],
    ["https://x.com/settings", "other", "other:/settings"],
    ["https://x.com/compose", "other", "other:/compose"],
    ["https://x.com/login", "other", "other:/login"],
    ["https://x.com/signup", "other", "other:/signup"],
    ["https://x.com/about", "other", "other:/about"],
    ["https://x.com/tos", "other", "other:/tos"],
    ["https://x.com/privacy", "other", "other:/privacy"],
    ["https://x.com/Explore", "other", "other:/Explore"],
    ["https://x.com/i", "other", "other:/i"],
    ["https://x.com/settings/with_replies", "other", "other:/settings/with_replies"],
    ["https://x.com/this-is-not-a-user", "other", "other:/this-is-not-a-user"],
    ["https://x.com/averyveryverylongname", "other", "other:/averyveryverylongname"],
    ["https://x.com/", "other", "other:/"],
    ["https://x.com/alice/status/abc", "other", "other:/alice/status/abc"],
    ["https://x.com/i/likes", "other", "other:/i/likes"],
  ])("%s → %s", (url, kind, key) => {
    expect(getPageInfo(url)).toEqual({ kind, key, url });
  });

  it("distinguishes searches, whatever the parameter order", () => {
    const key = (query: string) => getPageInfo(`https://x.com/search?${query}`).key;
    expect(key("q=a")).not.toBe(key("q=b"));
    expect(key("q=a")).not.toBe(key("q=a&f=live"));
    expect(key("q=a&f=live")).toBe(key("f=live&src=x&q=a"));
  });

  it.each([
    ["post", ["/i/status/123", "/nasa/status/123", "/NASA/status/123", "/NASA/status/123/photo/1"]],
    ["profile", ["/nasa", "/NASA", "/NASA/"]],
    ["profile tab", ["/nasa/with_replies", "/NASA/with_replies"]],
    ["profile order", ["/nasa?sort=popular", "/NASA?sort=popular"]],
    ["bookmarks", ["/i/bookmarks", "/i/history", "/i/history/bookmarks"]],
    ["likes", ["/i/history/likes", "/alice/likes", "/Alice/likes"]],
  ])("one key for every URL of the same list: %s", (_name, paths) => {
    const pages = paths.map((path) => getPageInfo(`https://x.com${path}`));
    expect(new Set(pages.map((page) => page.key)).size).toBe(1);
    // Only the key is unified.
    expect(pages.map((page) => page.url)).toEqual(paths.map((path) => `https://x.com${path}`));
  });

  it.each([
    ["posts of one user", "/alice/status/1", "/alice/status/2"],
    ["posts with a shared prefix", "/i/status/1", "/i/status/12"],
    ["users", "/alice", "/bob"],
    ["users on another tab", "/alice/media", "/bob/media"],
    ["bookmarks and a bookmark folder", "/i/bookmarks", "/i/bookmarks/123"],
    ["bookmark folders", "/i/bookmarks/123", "/i/bookmarks/456"],
    ["bookmarks and likes", "/i/history", "/i/history/likes"],
  ])("distinguishes %s", (_name, a, b) => {
    expect(getPageInfo(`https://x.com${a}`).key).not.toBe(getPageInfo(`https://x.com${b}`).key);
  });

  it("distinguishes profile tabs and users", () => {
    const keys = new Set(
      [
        "https://x.com/alice",
        "https://x.com/alice/with_replies",
        "https://x.com/alice/reposts",
        "https://x.com/alice/media",
        "https://x.com/bob",
      ].map((url) => getPageInfo(url).key),
    );
    expect(keys.size).toBe(5);
  });

  it("never throws on garbage", () => {
    expect(getPageInfo("::::").kind).toBe("other");
  });
});

describe("isOverlayUrl", () => {
  it.each([
    ["https://x.com/alice/status/123/photo/1", true],
    ["https://x.com/alice/status/123/video/1", true],
    ["https://x.com/compose/post", true],
    ["https://x.com/alice/status/123", false],
    ["https://x.com/home", false],
  ])("%s → %s", (url, expected) => {
    expect(isOverlayUrl(url)).toBe(expected);
  });
});
