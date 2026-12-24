// MAIN-world interceptor (docs/architecture.md §4). Wraps XMLHttpRequest and fetch, reads the
// results embedded in the HTML (server-data.ts), and forwards the raw JSON of target GraphQL
// responses to the ISOLATED world via window.postMessage.
// It never interprets the JSON and never sends requests of its own (design principle 7).
// Everything is wrapped in try/catch so that X itself is never affected.
// Must not use chrome.* (not available in the MAIN world).

import { matchOperation, parseRateLimitHeader } from "@/lib/interceptor/match";
import { watchServerData } from "@/lib/interceptor/server-data";
import type { XClient } from "@/shared/constants";
import {
  GRAPHQL_URL_PATTERN,
  POST_ACTION_OPERATIONS,
  X_WEB_POST_ACTIONS,
} from "@/shared/constants";
import type { InterceptedResponse, ObservedMutation } from "@/shared/messages";
import {
  INTERCEPT_MESSAGE_TYPE,
  isReceiverReady,
  OBSERVED_MUTATION_MESSAGE_TYPE,
} from "@/shared/messages";

export { matchOperation } from "@/lib/interceptor/match";

// Development-only diagnostic logging (never in production builds). This is the MAIN world, so
// `import.meta.env` support is unconfirmed elsewhere in the codebase; verified here to build fine.
const DEBUG = import.meta.env.DEV;

type OutgoingMessage = InterceptedResponse | ObservedMutation;

/** Messages kept until the ISOLATED world listens. Beyond this the newer ones are dropped. */
export const PENDING_LIMIT = 30;

/**
 * Messages in order of arrival while nobody listens yet, null once the receiver is ready. This
 * script starts with the page, the ISOLATED one only when the page is idle, and X does not
 * request the first page of a timeline again.
 */
let pending: OutgoingMessage[] | null = [];

/** Posts `message` to the ISOLATED world, or keeps it until that world listens. */
function deliver(message: OutgoingMessage): void {
  if (pending === null) {
    window.postMessage(message, location.origin);
    return;
  }
  // The first ones win: they hold the top of the list, later ones can be scrolled to.
  if (pending.length < PENDING_LIMIT) {
    // Copied because the body of a JSON XHR is the very object X goes on to use.
    pending.push(structuredClone(message));
  }
}

function flushPending(): void {
  const messages = pending ?? [];
  pending = null;
  if (DEBUG) {
    console.info(`[XAP] receiver ready, kept=${messages.length}`);
  }
  for (const message of messages) {
    try {
      window.postMessage(message, location.origin);
    } catch {
      // Ignore this one; the others still go out.
    }
  }
}

function waitForReceiver(): void {
  const onMessage = (event: MessageEvent<unknown>) => {
    try {
      if (event.source !== window || !isReceiverReady(event.data)) {
        return;
      }
      window.removeEventListener("message", onMessage);
      flushPending();
    } catch {
      // Never affect X.
    }
  };
  window.addEventListener("message", onMessage);
}

/** Where each X client sends its mutations, and what it calls them. */
const MUTATION_ENDPOINTS: ReadonlyMap<
  string,
  { client: XClient; path: RegExp; operations: ReadonlySet<string> }
> = new Map([
  [
    "x.com",
    {
      client: "legacy",
      path: /^\/i\/api\/graphql\/([\w-]+)\/([A-Za-z0-9_]+)(?:$|\/)/,
      operations: new Set<string>(POST_ACTION_OPERATIONS),
    },
  ],
  [
    "api.x.com",
    {
      client: "x-web",
      path: /^\/graphql\/([\w-]+)\/([A-Za-z0-9_]+)(?:$|\/)/,
      operations: new Set(Object.keys(X_WEB_POST_ACTIONS)),
    },
  ],
]);

/**
 * F-4C: when `url` is one of the post-action mutations (FavoriteTweet, …), returns the client it
 * belongs to, X's own operation name and the query id so the isolated world can learn the id.
 * Otherwise null.
 */
export function matchMutation(
  url: string,
): { operation: string; queryId: string; client: XClient } | null {
  if (typeof url !== "string" || url === "") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url, "https://x.com");
  } catch {
    return null;
  }
  const endpoint = MUTATION_ENDPOINTS.get(parsed.hostname);
  const match = endpoint?.path.exec(parsed.pathname);
  const queryId = match?.[1];
  const operation = match?.[2];
  if (
    endpoint === undefined ||
    queryId === undefined ||
    operation === undefined ||
    !endpoint.operations.has(operation)
  ) {
    return null;
  }
  return { operation, queryId, client: endpoint.client };
}

/** The window.postMessage payload for an observed mutation URL, or null when not one. */
export function observedMutationMessage(url: string): ObservedMutation | null {
  const match = matchMutation(url);
  return match === null ? null : { type: OBSERVED_MUTATION_MESSAGE_TYPE, ...match };
}

/** Forwards an observed post-action mutation URL (never its body or response). */
function postObservedMutation(url: string): void {
  try {
    const message = observedMutationMessage(url);
    if (message !== null) {
      deliver(message);
    }
  } catch {
    // Never affect X.
  }
}

const INSTALLED_FLAG = "__xAutoPlaylistInterceptorInstalled";
const RATE_LIMITED_STATUS = 429;

interface TrackedXhr extends XMLHttpRequest {
  __xapUrl?: string;
  /** Development builds only. */
  __xapMethod?: string;
}

function post(
  operation: string,
  url: string,
  status: number,
  body: unknown,
  remaining: string | null,
  reset: string | null,
): void {
  try {
    const message: InterceptedResponse = {
      type: INTERCEPT_MESSAGE_TYPE,
      operation,
      url,
      status,
      body,
      rateLimit: {
        remaining: parseRateLimitHeader(remaining),
        reset: parseRateLimitHeader(reset),
      },
      receivedAt: Date.now(),
    };
    deliver(message);
  } catch {
    // Ignore (e.g. body not structured-cloneable).
  }
}

/** Debug-only: extracts the raw GraphQL operation name regardless of whether it is a target. */
function extractGraphqlOperation(url: string): string | null {
  try {
    const pathname = new URL(url, location.origin).pathname;
    const match = GRAPHQL_URL_PATTERN.exec(pathname);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

const LOGGED_HOSTS: ReadonlySet<string> = new Set(["x.com", "api.x.com"]);

/** Debug-only: host and path without the query; long digit runs (ids) are masked. */
function describeUrl(url: string): { host: string; path: string } {
  const { hostname, pathname } = new URL(url, location.href);
  return { host: hostname, path: pathname.replace(/\d{5,}/g, "#") };
}

/** Debug-only: "<METHOD> <host><path>" for a non-GET request to X, otherwise null. */
function describeSend(method: string, url: string): string | null {
  try {
    const upper = method.toUpperCase();
    const { host, path } = describeUrl(url);
    return upper === "GET" || !LOGGED_HOSTS.has(host) ? null : `${upper} ${host}${path}`;
  } catch {
    return null;
  }
}

function logXhrSend(xhr: TrackedXhr): void {
  try {
    const target = describeSend(xhr.__xapMethod ?? "GET", xhr.__xapUrl ?? "");
    if (target === null) {
      return;
    }
    console.info(`[XAP] send ${target}`);
    // "loadend" also covers failures (status 0).
    xhr.addEventListener(
      "loadend",
      () => console.info(`[XAP] sent ${target} status=${xhr.status}`),
      { once: true },
    );
  } catch {
    // Never affect X.
  }
}

function logFetchSend(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  result: Promise<Response>,
): void {
  try {
    const own = typeof input === "object" && "method" in input ? input.method : "GET";
    const target = describeSend(init?.method ?? own, requestUrl(input));
    if (target === null) {
      return;
    }
    console.info(`[XAP] send ${target}`);
    void result.then(
      (response) => console.info(`[XAP] sent ${target} status=${response.status}`),
      () => console.info(`[XAP] sent ${target} failed`),
    );
  } catch {
    // Never affect X.
  }
}

function logSkip(url: string): void {
  if (!DEBUG) {
    return;
  }
  try {
    const raw = extractGraphqlOperation(url);
    if (raw !== null) {
      console.info(`[XAP] skip ${raw} host=${describeUrl(url).host}`);
    }
  } catch {
    // Ignore.
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readXhrBody(xhr: XMLHttpRequest): unknown {
  try {
    if (xhr.responseType === "json") {
      return xhr.response ?? null;
    }
    if (xhr.responseType === "" || xhr.responseType === "text") {
      return parseJson(xhr.responseText);
    }
  } catch {
    // Fall through.
  }
  return null;
}

function handleXhrLoad(xhr: TrackedXhr): void {
  try {
    const url = xhr.responseURL || xhr.__xapUrl || "";
    const operation = matchOperation(url);
    if (operation === null) {
      return;
    }
    const status = xhr.status;
    const body = status === RATE_LIMITED_STATUS ? null : readXhrBody(xhr);
    if (DEBUG) {
      try {
        const bytes = body === null || body === undefined ? 0 : JSON.stringify(body).length;
        console.info(`[XAP] intercept XHR ${operation} status=${status} bytes=${bytes}`);
      } catch {
        // Ignore.
      }
    }
    post(
      operation,
      url,
      status,
      body,
      xhr.getResponseHeader("x-rate-limit-remaining"),
      xhr.getResponseHeader("x-rate-limit-reset"),
    );
  } catch {
    // Never affect X.
  }
}

function patchXhr(): void {
  const proto = XMLHttpRequest.prototype;
  const originalOpen = proto.open;
  const originalSend = proto.send;

  proto.open = function open(this: TrackedXhr, ...args: unknown[]) {
    try {
      const rawUrl = args[1];
      this.__xapUrl = rawUrl instanceof URL ? rawUrl.href : String(rawUrl);
      postObservedMutation(this.__xapUrl);
      if (DEBUG) {
        this.__xapMethod = String(args[0]);
      }
    } catch {
      // Ignore.
    }
    return (originalOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof proto.open;

  proto.send = function send(this: TrackedXhr, body?: Document | XMLHttpRequestBodyInit | null) {
    try {
      if (this.__xapUrl !== undefined) {
        if (matchOperation(this.__xapUrl) !== null) {
          this.addEventListener("load", () => handleXhrLoad(this), { once: true });
        } else {
          logSkip(this.__xapUrl);
        }
        if (DEBUG) {
          logXhrSend(this);
        }
      }
    } catch {
      // Ignore.
    }
    return originalSend.call(this, body);
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

async function handleFetchResponse(operation: string, response: Response): Promise<void> {
  try {
    const status = response.status;
    let body: unknown = null;
    let bytes = 0;
    if (status !== RATE_LIMITED_STATUS) {
      const text = await response.clone().text();
      bytes = text.length;
      body = parseJson(text);
    }
    if (DEBUG) {
      console.info(`[XAP] intercept fetch ${operation} status=${status} bytes=${bytes}`);
    }
    post(
      operation,
      response.url,
      status,
      body,
      response.headers.get("x-rate-limit-remaining"),
      response.headers.get("x-rate-limit-reset"),
    );
  } catch {
    // Never affect X.
  }
}

function patchFetch(): void {
  const originalFetch = window.fetch;
  if (typeof originalFetch !== "function") {
    return;
  }
  window.fetch = function fetch(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const result = originalFetch.call(this ?? window, input, init);
    if (DEBUG) {
      logFetchSend(input, init, result);
    }
    try {
      const url = requestUrl(input);
      postObservedMutation(url);
      const operation = matchOperation(url);
      if (operation !== null) {
        void result.then(
          (response) => handleFetchResponse(operation, response),
          () => undefined,
        );
      } else {
        logSkip(url);
      }
    } catch {
      // Ignore.
    }
    return result;
  } as typeof window.fetch;
}

export function installInterceptor(): void {
  try {
    const flags = window as unknown as Record<string, unknown>;
    if (flags[INSTALLED_FLAG] === true) {
      return;
    }
    flags[INSTALLED_FLAG] = true;
  } catch {
    return;
  }
  try {
    // Before patching, so that the ready message cannot be missed.
    waitForReceiver();
  } catch {
    // Without the ready message nothing would ever be sent: post right away instead.
    pending = null;
  }
  try {
    patchXhr();
  } catch {
    // Ignore.
  }
  try {
    patchFetch();
  } catch {
    // Ignore.
  }
  try {
    watchServerData((operation, url, body) => post(operation, url, 200, body, null, null));
  } catch {
    // Ignore.
  }
}
