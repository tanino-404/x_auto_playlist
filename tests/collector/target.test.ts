import { describe, expect, it } from "vitest";
import { belongsToPage, readResponseTarget } from "@/lib/collector/target";
import { getPageInfo } from "@/lib/navigation";

const urlOf = (operation: string, variables: unknown) =>
  `https://api.x.com/graphql/q/${operation}?variables=${encodeURIComponent(JSON.stringify(variables))}`;

function belongs(operation: string, variables: unknown, page: string): boolean {
  const target = readResponseTarget(operation, urlOf(operation, variables));
  return belongsToPage(operation, target, getPageInfo(`https://x.com${page}`));
}

describe("readResponseTarget", () => {
  it.each([
    ["no variables", "UserTweets", "https://api.x.com/graphql/q/UserTweets"],
    ["broken JSON", "UserTweets", "https://api.x.com/graphql/q/UserTweets?variables=%7B"],
    ["broken escape", "UserTweets", "https://api.x.com/graphql/q/UserTweets?variables=%E0%A4%A"],
    ["not an object", "TweetDetail", urlOf("TweetDetail", 5)],
    ["null", "TweetDetail", urlOf("TweetDetail", null)],
    ["not a URL", "TweetDetail", "http://["],
    ["old client: userId only", "UserTweets", urlOf("UserTweets", { userId: "9" })],
    ["wrong type", "TweetDetail", urlOf("TweetDetail", { focalTweetId: 1 })],
    ["empty", "SearchTimeline", urlOf("SearchTimeline", { rawQuery: " " })],
    ["own page", "likesQuery", urlOf("likesQuery", { rest_id: "9" })],
    ["unknown operation", "Unknown", urlOf("Unknown", { screenName: "alice" })],
  ])("null when the URL does not say: %s", (_name, operation, url) => {
    expect(readResponseTarget(operation, url)).toBeNull();
  });

  it("reads relative URLs", () => {
    const url = urlOf("TweetDetail", { focalTweetId: "1" }).replace("https://api.x.com", "");
    expect(readResponseTarget("TweetDetail", url)).toEqual({ type: "post", postId: "1" });
  });
});

describe("belongsToPage", () => {
  it("needs the page kind to match in any case", () => {
    expect(belongs("UserMedia", { screenName: "alice" }, "/alice")).toBe(false);
    expect(belongs("UserMedia", { userId: "9" }, "/alice")).toBe(false);
    expect(belongs("UserMedia", { userId: "9" }, "/alice/media")).toBe(true);
  });

  it.each([
    ["UserOriginalsTimeline", { screenName: "ALICE" }, "/Alice", true],
    ["UserOriginalsTimeline", { screenName: "bob" }, "/alice", false],
    ["UserOriginalsTimeline", { screenName: "alice" }, "/alice/all", false],
    ["UserTweets", { screenName: "alice" }, "/alice/all", true],
    ["UserTweets", { screenName: "alice" }, "/alice", false],
    ["UserHighlightsTweets", { screenName: "alice" }, "/alice", false],
    ["UserHighlightsTweets", { userId: "9" }, "/alice", true],
    ["UserTweets", { screenName: "alice", sortByMostLiked: null }, "/alice/all?sort=x", true],
    ["UserTweets", { screenName: "alice", sortByMostLiked: true }, "/alice/all", false],
    ["UserTweets", { screenName: "alice", sortByMostLiked: true }, "/alice/all?sort=popular", true],
    ["UserTweets", { screenName: "alice" }, "/alice/all?sort=popular", false],
    ["UserVideoTimeline", { screenName: "alice" }, "/alice/media", true],
    ["UserRepliesTimeline", { screenName: "alice" }, "/alice/with_replies?sort=popular", true],
    ["UserRepliesTimeline", { screenName: "bob" }, "/alice/with_replies", false],
  ])("profile: %s %j on %s → %s", (operation, variables, page, expected) => {
    expect(belongs(operation, variables, page)).toBe(expected);
  });

  it.each([
    [{ focalTweetId: "1" }, "/alice/status/1", true],
    [{ focalTweetId: "1", cursor: "c" }, "/alice/status/1/photo/1", true],
    [{ focalTweetId: "2" }, "/alice/status/1", false],
  ])("post: %j on %s → %s", (variables, page, expected) => {
    expect(belongs("TweetDetail", variables, page)).toBe(expected);
  });

  it.each([
    ["cats", "/search?q=cats", true],
    [" Cats\u200B  AND dogs", "/search?q=cats%20and++DOGS ", true],
    ["dogs", "/search?q=cats", false],
    ["cat", "/search?q=cats", false],
    // Longer searches that contain this one.
    ["cats", "/search?q=cat", false],
    ["cats and dogs", "/search?q=cats", false],
    ["猫 動画", "/search?q=猫", false],
    // Operators added by X.
    ["cats near:me filter:follows", "/search?q=cats&pf=on&lf=on", true],
    ["cats filter:follows", "/search?q=cats&pf=on", true],
    ["cats filter:follows", "/search?q=cats", false],
    ["cats", "/search?q=cats&pf=on", false],
    ["cats filter:follows", "/search?q=cats%20filter:follows", true],
    ["cats filter:follows", "/search?q=cats%20filter:follows&pf=on", true],
    ["cats -filter:replies", "/search?q=cats", true],
    ["$& $1", "/search?q=%24%26%20%241", true],
    ["cats", "/search", true],
  ])("search: %j on %s → %s", (rawQuery, page, expected) => {
    expect(belongs("SearchByRawQuery", { rawQuery }, page)).toBe(expected);
    expect(belongs("SearchTimeline", { rawQuery, product: "NewTab" }, page)).toBe(expected);
  });

  it.each([
    ["Top", "", true],
    ["Top", "&f=live", false],
    ["Latest", "", false],
    ["Latest", "&f=live", true],
    ["LatestRelevant", "&f=live", true],
    ["Media", "&f=media", true],
    ["Videos", "&f=video", true],
    ["Media", "&f=user", false],
    ["Top", "&f=unknown", true],
  ])("search tab: product %s with %j → %s", (product, query, expected) => {
    const page = `/search?q=cats${query}`;
    expect(belongs("SearchByRawQuery", { rawQuery: "cats", product }, page)).toBe(expected);
  });
});
