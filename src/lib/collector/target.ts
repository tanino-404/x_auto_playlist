// Which page a timeline response belongs to. The operation name gives the page kind; the request
// variables say whose profile, which post or which search it is. X fetches a page as soon as its
// link is hovered, so responses for another page of the same kind arrive all the time.

import { operationToPageKinds } from "@/lib/collector/page";
import type { PageInfo } from "@/lib/navigation";

/** What the request variables pin down. */
export type ResponseTarget =
  | { type: "user"; screenName: string; popular: boolean }
  | { type: "post"; postId: string }
  | { type: "search"; query: string; tab: string | null };

/** The rewritten client's profile tab per operation; both tabs are "user-posts". */
const POSTS_TAB_PATHS: Readonly<Record<string, string | undefined>> = {
  UserOriginalsTimeline: undefined,
  UserTweets: "all",
};

/** `product` variable / `f` query value (lower case) → search tab. */
const SEARCH_TABS: ReadonlyMap<string, string> = new Map([
  ["top", "top"],
  ["live", "latest"],
  ["latest", "latest"],
  ["latestrelevant", "latest"],
  ["user", "people"],
  ["people", "people"],
  ["media", "media"],
  ["image", "media"],
  ["photos", "media"],
  ["video", "media"],
  ["videos", "media"],
  ["list", "lists"],
  ["lists", "lists"],
]);

/** Search filters: the query parameter (= "on") and what X appends to the search text for it. */
const SEARCH_FILTERS = [
  ["pf", "filter:follows"],
  ["lf", "near:me"],
] as const;

function readVariables(url: string): Record<string, unknown> | null {
  try {
    const raw = new URL(url, "https://x.com").searchParams.get("variables");
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/** Pure: the page a response was requested for, or null when the URL does not say. */
export function readResponseTarget(operation: string, url: string): ResponseTarget | null {
  const kinds = operationToPageKinds(operation);
  const variables = readVariables(url);
  if (variables === null) {
    return null;
  }
  if (kinds.includes("status")) {
    const postId = text(variables.focalTweetId);
    return postId === null ? null : { type: "post", postId };
  }
  if (kinds.includes("search")) {
    const query = text(variables.rawQuery);
    const product = text(variables.product)?.toLowerCase() ?? "";
    return query === null ? null : { type: "search", query, tab: SEARCH_TABS.get(product) ?? null };
  }
  if (kinds.some((kind) => kind.startsWith("user-"))) {
    // The old client sends userId only, which the page URL cannot be compared with.
    const screenName = text(variables.screenName);
    return screenName === null
      ? null
      : { type: "user", screenName, popular: variables.sortByMostLiked === true };
  }
  return null;
}

/** Same clean-up X applies to the search text, plus lower case. */
function normalizeQuery(query: string): string {
  return query
    .replace(/\u200B|\u200C|\u200D|\u2060|\uFEFF/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isSameSearch(
  target: Extract<ResponseTarget, { type: "search" }>,
  params: URLSearchParams,
): boolean {
  const pageTab = SEARCH_TABS.get(params.get("f")?.toLowerCase().replace(/ssr$/, "") ?? "");
  if (target.tab !== null && target.tab !== (pageTab ?? "top")) {
    return false;
  }
  const wanted = normalizeQuery(params.get("q") ?? "");
  if (wanted === "") {
    return true; // nothing to compare with.
  }
  const sent = normalizeQuery(target.query);
  if (!sent.includes(wanted)) {
    return false;
  }
  // X appends its filters as operators ("cats near:me"). A plain word left over means a longer,
  // different search ("cats and dogs").
  const added = sent
    .replace(wanted, " ")
    .split(" ")
    .filter((word) => word !== "");
  if (!added.every((word) => /^[-(]*[a-z_]+:\S+$/.test(word))) {
    return false;
  }
  return SEARCH_FILTERS.every(([param, operator]) =>
    params.get(param) === "on" ? sent.split(" ").includes(operator) : !added.includes(operator),
  );
}

/**
 * Pure: whether a response for `operation` belongs on `page`. Without a target (null) only the
 * page kind can be checked.
 */
export function belongsToPage(
  operation: string,
  target: ResponseTarget | null,
  page: PageInfo,
): boolean {
  if (!operationToPageKinds(operation).includes(page.kind)) {
    return false;
  }
  if (target === null) {
    return true;
  }
  const { pathname, searchParams } = new URL(page.url, "https://x.com");
  const [user, second, third] = pathname.split("/").filter((segment) => segment !== "");
  switch (target.type) {
    case "post":
      return third === target.postId;
    case "search":
      return isSameSearch(target, searchParams);
    case "user": {
      if (user?.toLowerCase() !== target.screenName.toLowerCase()) {
        return false;
      }
      if (page.kind !== "user-posts") {
        return true;
      }
      // Posts, "all" and highlights share a kind but are separate tabs, each with its own order.
      return (
        Object.hasOwn(POSTS_TAB_PATHS, operation) &&
        POSTS_TAB_PATHS[operation] === second &&
        target.popular === (searchParams.get("sort") === "popular")
      );
    }
  }
}
