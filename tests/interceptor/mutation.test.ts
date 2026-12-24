import { describe, expect, it } from "vitest";
import { matchMutation, observedMutationMessage } from "@/lib/interceptor";
import { POST_ACTION_OPERATIONS, X_WEB_POST_ACTIONS } from "@/shared/constants";
import { isObservedMutation, OBSERVED_MUTATION_MESSAGE_TYPE } from "@/shared/messages";

describe("observedMutationMessage (F-4C)", () => {
  it.each([...POST_ACTION_OPERATIONS])("forwards %s with its query id", (operation) => {
    const message = observedMutationMessage(
      `https://x.com/i/api/graphql/lI07N6Otwv1PhnEgXILM7A/${operation}`,
    );
    expect(message).toEqual({
      type: OBSERVED_MUTATION_MESSAGE_TYPE,
      operation,
      queryId: "lI07N6Otwv1PhnEgXILM7A",
      client: "legacy",
    });
    expect(isObservedMutation(message)).toBe(true);
  });

  it.each(Object.keys(X_WEB_POST_ACTIONS))("forwards %s of the x-web client", (operation) => {
    const message = observedMutationMessage(
      `https://api.x.com/graphql/gWHQmsY1Atd_XuOoMR2v5A/${operation}`,
    );
    expect(message).toEqual({
      type: OBSERVED_MUTATION_MESSAGE_TYPE,
      operation,
      queryId: "gWHQmsY1Atd_XuOoMR2v5A",
      client: "x-web",
    });
    expect(isObservedMutation(message)).toBe(true);
  });

  it("accepts relative URLs and ignores the query string", () => {
    expect(matchMutation("/i/api/graphql/ab-C_1/CreateBookmark?x=1")).toEqual({
      operation: "CreateBookmark",
      queryId: "ab-C_1",
      client: "legacy",
    });
  });

  it.each([
    "https://api.x.com/graphql/q/HomeTimeline",
    "https://api.x.com/graphql/FavoriteTweet",
    // Names and paths of one client are not accepted on the other's host.
    "https://api.x.com/graphql/q/UnfavoriteTweet",
    "https://api.x.com/graphql/q/CreateBookmark",
    "https://api.x.com/i/api/graphql/q/FavoriteTweet",
    "https://x.com/graphql/q/FavoriteTweet",
    "https://x.com/i/api/graphql/q/likeButtonControlUnfavoriteMutation",
    "https://example.com/graphql/q/FavoriteTweet",
    "https://example.com/proxy/graphql/q/FavoriteTweet",
    "https://example.com/x/i/api/graphql/q/FavoriteTweet",
    "https://x.com/i/api/graphql/q/HomeTimeline",
    "https://x.com/i/api/graphql/q/CreateTweet",
    "https://x.com/i/api/graphql/q/FavoriteTweetX",
    "https://x.com/i/api/graphql/FavoriteTweet",
    "https://x.com/home?u=/i/api/graphql/q/FavoriteTweet",
    "",
  ])("ignores %j", (url) => {
    expect(observedMutationMessage(url)).toBeNull();
  });
});
