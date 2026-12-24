// The response format of X's rewritten web client (2026-12). All ids, names and texts are made up.
// Field names marked "scripts" were read from X's client scripts, not seen in a live response.

import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import {
  inspectTimelineResponse,
  parseTimelineResponse,
  parseTweetResult,
  parseTweetResults,
} from "@/lib/collector/parse";
import { createCollectorPipeline } from "@/lib/collector/pipeline";
import { getPageInfo } from "@/lib/navigation";
import { createPostCache } from "@/lib/post-cache";
import { INTERCEPT_MESSAGE_TYPE } from "@/shared/messages";
import type { PlaylistItem } from "@/shared/types";
import { DEFAULT_SETTINGS } from "@/shared/types";
import { loadFixture } from "./fixtures";

const NOW = 1_790_000_000_000;
type Fields = Record<string, unknown>;

const photo = (id: string): Fields => ({
  __typename: "ApiMediaEntity",
  id_str: id,
  type: "photo",
  media_url_https: `https://pbs.twimg.com/media/n${id}.jpg`,
  original_info: { width: 1200, height: 800 },
});

const video = (id: string): Fields => ({
  __typename: "ApiMediaEntity",
  id_str: id,
  type: "video",
  media_url_https: `https://pbs.twimg.com/media/n${id}.jpg`,
  original_info: { width: 1280, height: 720 },
  video_info: {
    duration_millis: 4200,
    variants: [
      { content_type: "application/x-mpegURL", url: `https://video.twimg.com/v/${id}/a.m3u8` },
      {
        bitrate: 288000,
        content_type: "video/mp4",
        url: `https://video.twimg.com/v/${id}/vid/avc1/480x270/a.mp4`,
      },
      {
        bitrate: 2176000,
        content_type: "video/mp4",
        url: `https://video.twimg.com/v/${id}/vid/avc1/1280x720/b.mp4`,
      },
    ],
  },
});

const tweet = (id: string, media: Fields[], extra: Fields = {}): Fields => ({
  __typename: "Tweet",
  rest_id: id,
  core: {
    user_results: {
      result: {
        __typename: "User",
        rest_id: "9001",
        core: { name: "Erin", screen_name: "erin" },
        avatar: { image_url: "https://pbs.twimg.com/profile_images/9001/erin_normal.jpg" },
      },
    },
  },
  details: { full_text: `text of ${id}` },
  // The real response keeps a stub here that holds nothing playable.
  legacy: { entities: { media: media.map(() => ({ expanded_url: "https://x.com/e/1" })) } },
  media_entities2: media,
  ...extra,
});

const itemContent = (result: Fields, extra: Fields = {}): Fields => ({
  __typename: "TimelineTweet",
  tweet_results: { rest_id: result.rest_id, result },
  ...extra,
});

const entry = (entryId: string, result: Fields, extra: Fields = {}): Fields => ({
  entry_id: entryId,
  content: { __typename: "TimelineTimelineItem", itemContent: itemContent(result, extra) },
});

const moduleItem = (entryId: string, result: Fields, extra: Fields = {}): Fields => ({
  entry_id: entryId,
  item: { itemContent: itemContent(result, extra) },
});

const cursor = (entryId: string): Fields => ({
  entry_id: entryId,
  content: { __typename: "TimelineTimelineCursor", cursor_type: "Bottom", value: "c" },
});

const timeline = (...instructions: Fields[]): Fields => ({
  data: {
    user_result_by_screen_name: {
      result: { profile_user_originals_timeline: { timeline: { instructions } } },
    },
  },
});

const addEntries = (...entries: Fields[]): Fields => ({
  __typename: "TimelineAddEntries",
  entries,
});

const ids = (body: unknown) => parseTimelineResponse(body, NOW).map((post) => post.postId);

describe("new format: timeline", () => {
  it("reads instructions by __typename: pinned entry, entries, module and added module items", () => {
    const body = timeline(
      { __typename: "TimelineClearCache" },
      { __typename: "TimelinePinEntry", entry: entry("tweet-101", tweet("101", [video("1")])) },
      addEntries(entry("tweet-102", tweet("102", [photo("2")])), {
        entry_id: "profile-conversation-1",
        content: {
          __typename: "TimelineTimelineModule",
          items: [moduleItem("profile-conversation-1-tweet-103", tweet("103", [photo("3")]))],
        },
      }),
      {
        __typename: "TimelineAddToModule",
        module_items: [moduleItem("grid-0-tweet-104", tweet("104", [photo("4")]))],
      },
      { __typename: "TimelineTerminateTimeline", direction: "Bottom" },
    );
    expect(ids(body)).toEqual(["101", "102", "103", "104"]);
  });

  it("ignores unknown instructions", () => {
    const body = timeline({
      __typename: "TimelineShowAlert",
      entries: [entry("tweet-1", tweet("1", []))],
    });
    expect(ids(body)).toEqual([]);
  });

  it("treats a cursor-only response as found but empty", () => {
    const wrapped = {
      entry_id: "more",
      content: {
        __typename: "TimelineTimelineItem",
        itemContent: { __typename: "TimelineTimelineCursor" },
      },
    };
    expect(
      inspectTimelineResponse(
        timeline(
          addEntries(
            cursor("cursor-bottom-1"),
            cursor("opaque-id"),
            { entry_id: "cursor-top-1", content: {} },
            wrapped,
          ),
        ),
      ),
    ).toEqual({ posts: [], instructionsFound: true, contentEntryCount: 0 });
  });

  it("drops ads: promoted- ids and promoted_metadata, in entries and in modules", () => {
    const promoted = { promoted_metadata: { impression_id: "x" } };
    const inspection = inspectTimelineResponse(
      timeline(
        addEntries(
          entry("promoted-tweet-201", tweet("201", [photo("21")])),
          entry("tweet-202", tweet("202", [photo("22")]), promoted),
          entry("tweet-203", tweet("203", [photo("23")]), { promoted_metadata: null }),
          {
            entry_id: "module-1",
            content: {
              items: [
                moduleItem("module-1-tweet-204", tweet("204", [photo("24")]), promoted),
                moduleItem("module-1-tweet-205", tweet("205", [photo("25")])),
              ],
            },
          },
        ),
        {
          __typename: "TimelineAddToModule",
          module_items: [
            moduleItem("promoted-tweet-206", tweet("206", [photo("26")])),
            moduleItem("module-1-tweet-207", tweet("207", [photo("27")]), promoted),
          ],
        },
      ),
      NOW,
    );
    expect(inspection.posts.map((post) => post.postId)).toEqual(["203", "205"]);
    expect(inspection.contentEntryCount).toBe(2);
  });

  it("reads old and new entries from the same response", () => {
    const old = loadFixture("likes.json") as { data: Fields };
    const body = timeline(addEntries(entry("tweet-301", tweet("301", [photo("31")]))));
    expect(ids({ data: { ...old.data, ...(body.data as Fields) } })).toEqual([
      "3001",
      "3002",
      "301",
    ]);
  });
});

describe("new format: one post", () => {
  it("fills a video item from media_entities2, details and core; the id is id_str", () => {
    const post = parseTweetResult(tweet("401", [video("41")]), NOW);
    expect(post?.items).toHaveLength(1);
    expect(post?.items[0]).toMatchObject({
      id: "41",
      kind: "video",
      postId: "401",
      postUrl: "https://x.com/erin/status/401",
      text: "text of 401",
      author: { name: "Erin", screenName: "erin" },
      thumbnailUrl: "https://pbs.twimg.com/media/n41.jpg",
      durationMs: 4200,
      playable: true,
    });
    expect(post?.items[0]?.sources.map((source) => source.bitrate ?? null)).toEqual([
      2176000,
      288000,
      null,
    ]);
    expect(post?.items[0]).not.toHaveProperty("post");
  });

  it("still prefers media_key when there is one", () => {
    const post = parseTweetResult(tweet("402", [{ ...photo("42"), media_key: "3_42" }]), NOW);
    expect(post?.items[0]?.id).toBe("3_42");
  });

  it("keeps a post without media, with no items", () => {
    expect(parseTweetResult(tweet("403", []), NOW)).toEqual({ postId: "403", items: [] });
    const { media_entities2: _, ...without } = tweet("404", []);
    expect(parseTweetResult(without, NOW)).toEqual({ postId: "404", items: [] });
  });

  it("note_tweet text wins over details.full_text (scripts)", () => {
    const post = parseTweetResult(
      tweet("405", [photo("45")], {
        note_tweet: { note_tweet_results: { result: { text: "the whole long text" } } },
      }),
      NOW,
    );
    expect(post?.items[0]?.text).toBe("the whole long text");
  });

  it("unwraps TweetWithVisibilityResults and skips tombstones", () => {
    const wrapped = {
      __typename: "TweetWithVisibilityResults",
      tweet: tweet("406", [photo("46")]),
    };
    expect(parseTweetResult(wrapped, NOW)?.items).toHaveLength(1);
    expect(parseTweetResult({ __typename: "TweetTombstone" }, NOW)).toBeNull();
  });

  it("reads the viewer flags from perspective (scripts)", () => {
    const flags = (perspective: Fields) =>
      parseTweetResult(tweet("407", [photo("47")], { perspective }), NOW)?.items[0]?.post;
    expect(flags({ favorited: true, bookmarked: false, retweeted: true })).toEqual({
      favorited: true,
      bookmarked: false,
      retweeted: true,
    });
    expect(flags({ bookmarked: true })).toEqual({
      favorited: false,
      bookmarked: true,
      retweeted: false,
    });
    expect(flags({})).toBeUndefined();
  });
});

describe("new format: reposts and quotes (scripts)", () => {
  const quoted = tweet("502", [photo("52")]);
  const quote = tweet("501", [video("51")], { quoted_tweet_results: { result: quoted } });

  it("expands a repost to the original, without the repost itself", () => {
    const repost = tweet("503", [], {
      legacy: {
        retweeted_status_results: { rest_id: "504", result: tweet("504", [video("54")]) },
      },
    });
    const posts = parseTweetResults(repost, NOW);
    expect(posts.map((post) => post.postId)).toEqual(["504"]);
    expect(posts[0]?.aliasIds).toEqual(["503"]);
    expect(posts[0]?.items.map((item) => item.id)).toEqual(["54"]);
  });

  it("lets the post cache find the original by the repost's id", () => {
    const original = tweet("507", [video("57")]);
    const repost = tweet("506", [], {
      legacy: { retweeted_status_results: { result: original } },
    });
    const body = timeline(addEntries(entry("tweet-507", original), entry("tweet-506", repost)));
    const posts = parseTimelineResponse(body, NOW);
    expect(posts.map((post) => [post.postId, post.aliasIds])).toEqual([["507", ["506"]]]);
    expect(posts.flatMap((post) => post.items.map((item) => item.id))).toEqual(["57"]);
    const cache = createPostCache();
    for (const post of posts) {
      cache.put(post);
    }
    expect(cache.get("506")?.postId).toBe("507");
  });

  it("returns the quoting and the quoted post, each once", () => {
    const body = timeline(addEntries(entry("tweet-501", quote)));
    const posts = parseTimelineResponse(body, NOW);
    expect(posts.map((post) => post.postId)).toEqual(["501", "502"]);
    expect(posts.flatMap((post) => post.items.map((item) => item.id))).toEqual(["51", "52"]);
  });

  it("does not repeat posts when a quote is also reposted and listed on its own", () => {
    const repost = tweet("505", [], { legacy: { retweeted_status_results: { result: quote } } });
    const body = timeline(
      addEntries(entry("tweet-505", repost), entry("tweet-501", quote), entry("tweet-502", quoted)),
    );
    expect(ids(body)).toEqual(["501", "502"]);
  });
});

describe("new format: pipeline", () => {
  it.each([
    ["BookmarkTimeline", "https://x.com/i/bookmarks"],
    ["likesQuery", "https://x.com/erin/likes"],
    ["SearchByRawQuery", "https://x.com/search?q=cats"],
    ["UserOriginalsTimeline", "https://x.com/erin"],
  ])("%s is cached and appended on its page (%s)", (operation, url) => {
    const added: PlaylistItem[] = [];
    const postCache = createPostCache();
    const handle = createCollectorPipeline({
      store: {
        settings: signal({ ...DEFAULT_SETTINGS }),
        addItems: (items) => {
          added.push(...items);
        },
        setRateLimit: () => {},
        setCollectorStatus: () => {},
      },
      postCache,
      navigation: { current: signal(getPageInfo(url)) },
    });
    handle({
      type: INTERCEPT_MESSAGE_TYPE,
      operation,
      url: `https://api.x.com/graphql/q/${operation}`,
      status: 200,
      body: timeline(addEntries(entry("tweet-601", tweet("601", [video("61")])))),
      rateLimit: { remaining: 499, reset: null },
      receivedAt: NOW,
    });
    expect(added.map((item) => item.id)).toEqual(["61"]);
    expect(postCache.get("601")?.items).toHaveLength(1);
  });

  it.each(["auto", "manual"] as const)(
    "HomeLatestTimelineQuery (Following tab) on home, %s mode",
    (mode) => {
      const added: PlaylistItem[] = [];
      const postCache = createPostCache();
      const handle = createCollectorPipeline({
        store: {
          settings: signal({ ...DEFAULT_SETTINGS, mode }),
          addItems: (items) => {
            added.push(...items);
          },
          setRateLimit: () => {},
          setCollectorStatus: () => {},
        },
        postCache,
        navigation: { current: signal(getPageInfo("https://x.com/home")) },
      });
      handle({
        type: INTERCEPT_MESSAGE_TYPE,
        operation: "HomeLatestTimelineQuery",
        url: "https://api.x.com/graphql/q/HomeLatestTimelineQuery",
        status: 200,
        body: {
          data: {
            home: {
              home_timeline_urt: {
                instructions: [addEntries(entry("tweet-701", tweet("701", [video("71")])))],
              },
            },
          },
        },
        rateLimit: { remaining: 499, reset: null },
        receivedAt: NOW,
      });
      expect(added.map((item) => item.id)).toEqual(mode === "auto" ? ["71"] : []);
      expect(postCache.get("701")?.items.map((item) => item.id)).toEqual(["71"]);
    },
  );
});
