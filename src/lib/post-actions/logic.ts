// Pure helpers for post actions (F-4C, docs/architecture.md §6.8). No DOM, no chrome.*.

import { type MessageKey, t } from "@/lib/i18n";
import type { PostActionOperation, XClient } from "@/shared/constants";
import { POST_ACTION_OPERATIONS, X_WEB_BEARER, X_WEB_POST_ACTIONS } from "@/shared/constants";
import type { PostFlags } from "@/shared/types";

export type PostAction = "like" | "bookmark" | "repost";

export type PostActionFailure =
  | "disabled"
  | "no-query-id"
  | "unauthorized"
  | "rate-limited"
  | "network"
  /** X error code 226: the request looked automated. */
  | "automation-suspected"
  | "unknown";

export type PostActionResult =
  | { ok: true; action: PostAction; on: boolean }
  | {
      ok: false;
      action: PostAction;
      reason: PostActionFailure;
      status?: number;
      /** X's error code from the response body (226 wins over others), when present. */
      code?: number;
    };

export type QueryIds = Partial<Record<PostActionOperation, string>>;

/** A query id together with the client it belongs to and that client's name of the operation. */
export interface LearnedQueryId {
  client: XClient;
  name: string;
  queryId: string;
}

/** The mutations behind the like / repost buttons. There is no bookmark button (§6.8). */
const BUTTON_OPERATIONS = [
  "FavoriteTweet",
  "UnfavoriteTweet",
  "CreateRetweet",
  "DeleteRetweet",
] as const satisfies readonly PostActionOperation[];

const OPERATION_SET: ReadonlySet<string> = new Set(POST_ACTION_OPERATIONS);
const X_WEB_OPERATIONS: ReadonlyMap<string, PostActionOperation> = new Map(
  Object.entries(X_WEB_POST_ACTIONS),
);
const QUERY_ID_PATTERN = /^[\w-]+$/;

export function isPostActionOperation(value: string): value is PostActionOperation {
  return OPERATION_SET.has(value);
}

/** The operation a client calls `name`, or null when it is not a post action. */
export function operationOf(client: XClient, name: string): PostActionOperation | null {
  if (client === "x-web") {
    return X_WEB_OPERATIONS.get(name) ?? null;
  }
  return isPostActionOperation(name) ? name : null;
}

/** The client's own name of `operation`, or null when it is not supported there (bookmarks). */
export function operationNameFor(client: XClient, operation: PostActionOperation): string | null {
  if (client === "legacy") {
    return operation;
  }
  for (const [name, mapped] of X_WEB_OPERATIONS) {
    if (mapped === operation) {
      return name;
    }
  }
  return null;
}

export function isValidQueryId(value: string): boolean {
  return QUERY_ID_PATTERN.test(value);
}

const OPS = POST_ACTION_OPERATIONS.join("|");
const QUOTE = "[\"'`]";
const FORWARD = new RegExp(
  String.raw`queryId\s*:\s*${QUOTE}([\w-]+)${QUOTE}\s*,\s*operationName\s*:\s*${QUOTE}(${OPS})${QUOTE}`,
  "g",
);
const REVERSE = new RegExp(
  String.raw`operationName\s*:\s*${QUOTE}(${OPS})${QUOTE}\s*,\s*queryId\s*:\s*${QUOTE}([\w-]+)${QUOTE}`,
  "g",
);

/**
 * Scans X's client bundle source for the query ids of the six post-action mutations, e.g.
 * `e.exports={queryId:"lI07N6Otwv1PhnEgXILM7A",operationName:"FavoriteTweet",…}`.
 * Both key orders are accepted. The first occurrence of an operation wins.
 */
export function extractQueryIds(source: string): QueryIds {
  const ids: QueryIds = {};
  if (typeof source !== "string" || source === "") {
    return ids;
  }
  for (const match of source.matchAll(FORWARD)) {
    const [, queryId, operation] = match;
    if (queryId !== undefined && operation !== undefined && isPostActionOperation(operation)) {
      ids[operation] ??= queryId;
    }
  }
  for (const match of source.matchAll(REVERSE)) {
    const [, operation, queryId] = match;
    if (queryId !== undefined && operation !== undefined && isPostActionOperation(operation)) {
      ids[operation] ??= queryId;
    }
  }
  return ids;
}

const X_WEB_PARAMS = /\bparams\s*:\s*\{\s*id\s*:\s*(["'`])([\w-]+)\1/g;
const X_WEB_KIND = /\bname\s*:\s*(["'`])(\w+)\1\s*,\s*operationKind\s*:\s*(["'`])(\w+)\3/;
/** How far after the id the name may be; `metadata` sits in between and is usually empty. */
const X_WEB_PARAMS_SPAN = 4000;

/**
 * Same as extractQueryIds for the x-web client, whose compiled requests end with
 * `params:{id:"gWHQmsY1Atd_XuOoMR2v5A",metadata:{},name:"FavoriteTweet",operationKind:"mutation",…}`
 * (quoted with backticks). The keys of the result are our operation names, not X's.
 */
export function extractXWebQueryIds(source: string): QueryIds {
  const ids: QueryIds = {};
  const starts = [...source.matchAll(X_WEB_PARAMS)];
  starts.forEach((match, index) => {
    // Up to the next params block, so an id is never paired with another request's name.
    const from = match.index + match[0].length;
    const to = Math.min(starts[index + 1]?.index ?? source.length, from + X_WEB_PARAMS_SPAN);
    const kind = X_WEB_KIND.exec(source.slice(from, to));
    const operation = kind?.[4] === "mutation" ? operationOf("x-web", kind[2] ?? "") : null;
    if (operation !== null) {
      ids[operation] ??= match[2];
    }
  });
  return ids;
}

/** True when every mutation behind a button is known. */
export function hasAllQueryIds(ids: Partial<Record<PostActionOperation, unknown>>): boolean {
  return BUTTON_OPERATIONS.every((operation) => ids[operation] !== undefined);
}

/** The flag an action toggles. */
export function flagOf(action: PostAction): keyof PostFlags {
  switch (action) {
    case "like":
      return "favorited";
    case "bookmark":
      return "bookmarked";
    case "repost":
      return "retweeted";
  }
}

/** Mutation for turning `action` on or off. */
export function operationFor(action: PostAction, on: boolean): PostActionOperation {
  switch (action) {
    case "like":
      return on ? "FavoriteTweet" : "UnfavoriteTweet";
    case "bookmark":
      return on ? "CreateBookmark" : "DeleteBookmark";
    case "repost":
      return on ? "CreateRetweet" : "DeleteRetweet";
  }
}

/** Variables of the old client. x-web takes only `tweetId` for all of its mutations. */
export function variablesFor(
  operation: PostActionOperation,
  postId: string,
): Record<string, unknown> {
  switch (operation) {
    case "CreateRetweet":
      return { tweet_id: postId, dark_request: false };
    case "DeleteRetweet":
      // X's web client sends `source_tweet_id` for DeleteRetweet; `tweet_id` is kept as well
      // (unused variables are ignored by the server).
      return { tweet_id: postId, source_tweet_id: postId, dark_request: false };
    default:
      return { tweet_id: postId };
  }
}

export interface PostActionRequest {
  url: string;
  init: RequestInit & { headers: Record<string, string>; body: string };
}

export function buildRequest(
  operation: PostActionOperation,
  { client, name, queryId }: LearnedQueryId,
  postId: string,
  csrfToken: string,
  language = "ja",
): PostActionRequest {
  const xWeb = client === "x-web";
  return {
    url: `${xWeb ? "https://api.x.com/graphql" : "https://x.com/i/api/graphql"}/${queryId}/${name}`,
    init: {
      method: "POST",
      credentials: "include",
      headers: {
        authorization: `Bearer ${X_WEB_BEARER}`,
        "x-csrf-token": csrfToken,
        "x-twitter-auth-type": "OAuth2Session",
        "x-twitter-active-user": "yes",
        "x-twitter-client-language": language,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        xWeb
          ? { queryId, variables: { tweetId: postId } }
          : { variables: variablesFor(operation, postId), queryId },
      ),
    },
  };
}

/** Value of the ct0 cookie (X's CSRF token), or null when logged out. */
export function readCsrfToken(cookie: string): string | null {
  for (const part of cookie.split(";")) {
    const [rawName, ...rest] = part.split("=");
    if (rawName?.trim() === "ct0") {
      const value = rest.join("=").trim();
      return value === "" ? null : decodeURIComponent(value);
    }
  }
  return null;
}

export type ResponseVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: Exclude<PostActionFailure, "disabled" | "network">;
      status: number;
      code?: number;
      /** errors[0].message, for logging. */
      message?: string;
    };

const AUTOMATION_SUSPECTED_CODE = 226;

/**
 * HTTP status + parsed body → success or failure reason. 200 with `errors` is a failure; so is
 * 200 without `data` from the x-web client.
 */
export function classifyResponse(
  status: number,
  body: unknown,
  client: XClient = "legacy",
): ResponseVerdict {
  if (status === 401 || status === 403) {
    return { ok: false, reason: "unauthorized", status };
  }
  if (status === 429) {
    return { ok: false, reason: "rate-limited", status };
  }
  if (status < 200 || status >= 300) {
    return { ok: false, reason: "unknown", status };
  }
  if (typeof body !== "object" || body === null) {
    return { ok: false, reason: "unknown", status };
  }
  const errors = (body as { errors?: unknown }).errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const codes = errors.map((error) => (error as { code?: unknown } | null)?.code);
    const first = errors[0] as { code?: unknown; message?: unknown } | null;
    const verdict: ResponseVerdict = {
      ok: false,
      reason: codes.includes(AUTOMATION_SUSPECTED_CODE) ? "automation-suspected" : "unknown",
      status,
    };
    const code = codes.includes(AUTOMATION_SUSPECTED_CODE)
      ? AUTOMATION_SUSPECTED_CODE
      : first?.code;
    if (typeof code === "number") {
      verdict.code = code;
    }
    if (typeof first?.message === "string") {
      verdict.message = first.message;
    }
    return verdict;
  }
  if (client === "x-web" && ((body as { data?: unknown }).data ?? null) === null) {
    return { ok: false, reason: "unknown", status };
  }
  return { ok: true };
}

const SUCCESS_KEY: Record<PostAction, [on: MessageKey, off: MessageKey]> = {
  like: ["toast.like.done", "toast.like.undone"],
  bookmark: ["toast.bookmark.done", "toast.bookmark.undone"],
  repost: ["toast.repost.done", "toast.repost.undone"],
};

const FAILURE_KEY: Record<PostAction, [on: MessageKey, off: MessageKey]> = {
  like: ["toast.like.failed", "toast.like.undoFailed"],
  bookmark: ["toast.bookmark.failed", "toast.bookmark.undoFailed"],
  repost: ["toast.repost.failed", "toast.repost.undoFailed"],
};

const FAILURE_REASON_KEY: Record<PostActionFailure, MessageKey> = {
  disabled: "toast.reason.disabled",
  "no-query-id": "toast.reason.noQueryId",
  unauthorized: "toast.reason.unauthorized",
  "rate-limited": "toast.reason.rateLimited",
  network: "toast.reason.network",
  "automation-suspected": "toast.reason.automationSuspected",
  unknown: "toast.reason.unknown",
};

/**
 * Toast text for a result, in the current UI language (F-60). `on` is the requested state
 * (true = like / bookmark / repost).
 */
export function noticeText(result: PostActionResult, on: boolean): string {
  const index = on ? 0 : 1;
  if (result.ok) {
    return t(SUCCESS_KEY[result.action][index]);
  }
  if (result.status === 404) {
    // X refuses this mutation without its own signature header (seen with CreateBookmark).
    return t(FAILURE_KEY[result.action][index]) + t("toast.reason.unavailable");
  }
  return t(FAILURE_KEY[result.action][index]) + t(FAILURE_REASON_KEY[result.reason]);
}

/** x-twitter-client-language: the first two letters of navigator.language (default "ja"). */
export function clientLanguage(language: string | undefined): string {
  const code = (language ?? "").slice(0, 2).toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : "ja";
}
