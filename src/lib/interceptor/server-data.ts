// First GraphQL results that X's server puts into the HTML instead of letting the page request
// them. No request is made for these, so the fetch / XHR wrappers never see them.
//
// The page's inline scripts assign `self.$_TSR = {…}` (TanStack Start) and then `$_TSR.router`.
// router.dehydratedData holds messages: an array of those sent before the HTML was built, and a
// ReadableStream of the rest. X reads both once its own scripts start.
// Runs in the MAIN world. X must find everything as if we were not here: the properties end up as
// plain assignments would have left them, and X's stream is replaced by an equal branch.

import { matchOperation } from "@/lib/interceptor/match";

// Development-only diagnostic logging; stripped from production builds. Never logs contents.
const DEBUG = import.meta.env.DEV;

const BOOTSTRAP_KEY = "$_TSR";
const ROUTER_KEY = "router";
const STREAM_KEY = "graphqlRequestStream";
const MESSAGES_KEY = "messagesBeforeDehydration";

/** X's numbers for a message's `kind` and for its `result.kind`. */
const MESSAGE_STARTED = 0;
const MESSAGE_COMPLETED = 1;
const RESULT_OK = 0;

/** Same host as the rewritten client's own requests, the only client that embeds results. */
const GRAPHQL_BASE = "https://api.x.com/graphql";

export type ServerResponseHandler = (operation: string, url: string, body: unknown) => void;

type Fields = Record<PropertyKey, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null;
}

function log(text: string): void {
  if (DEBUG) {
    console.info(`[XAP] server data: ${text}`);
  }
}

/**
 * Pure: the URL X would have requested. `key` is the query id directly followed by the variables
 * as JSON. Null when `name` is not an operation we forward or the key looks different.
 */
export function serverRequestUrl(name: string, key: string): string | null {
  const split = key.indexOf("{");
  const queryId = split === -1 ? key : key.slice(0, split);
  if (!/^[\w-]+$/.test(queryId)) {
    return null;
  }
  const query = split === -1 ? "" : `?variables=${encodeURIComponent(key.slice(split))}`;
  const url = `${GRAPHQL_BASE}/${queryId}/${name}${query}`;
  return matchOperation(url) === name ? url : null;
}

/**
 * Interprets the messages in the order given and reports each successful result once. Only the
 * start message names the operation, so completions are matched by request id. Anything
 * unexpected is skipped; messages are never modified (X reads the same objects).
 */
export function createServerMessageReader(
  onResponse: ServerResponseHandler,
): (message: unknown) => void {
  const started = new Map<unknown, { name: string; key: string }>();

  return (message) => {
    if (!isObject(message)) {
      return;
    }
    const { kind, requestId } = message;
    if (kind === MESSAGE_STARTED) {
      const { name, key } = message;
      if (typeof name === "string" && typeof key === "string" && requestId !== undefined) {
        started.set(requestId, { name, key });
        log(`started ${name}`);
      }
      return;
    }
    const request = kind === MESSAGE_COMPLETED ? started.get(requestId) : undefined;
    if (request === undefined) {
      return;
    }
    started.delete(requestId);
    const { name, key } = request;
    const { result } = message;
    const text = isObject(result) && result.kind === RESULT_OK ? result.value : undefined;
    if (typeof text !== "string") {
      log(`completed ${name} failed bytes=0`); // X requests it itself then.
      return;
    }
    log(`completed ${name} ok bytes=${text.length}`);
    const url = serverRequestUrl(name, key);
    if (url === null) {
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    if (isObject(body)) {
      onResponse(name, url, body);
    }
  };
}

/**
 * Splits X's stream: one branch goes back to where X looks for it, the other is returned. Null,
 * with X's stream left alone, when that is not safely possible.
 */
function branchStream(data: Fields): ReadableStream<unknown> | null {
  const property = Object.getOwnPropertyDescriptor(data, STREAM_KEY);
  const stream: unknown = property?.value;
  // Checked before tee(), which locks the original for good.
  if (property?.writable !== true || !(stream instanceof ReadableStream) || stream.locked) {
    return null;
  }
  const [forX, forUs] = stream.tee();
  data[STREAM_KEY] = forX;
  return forUs;
}

async function readAll(
  stream: ReadableStream<unknown>,
  read: (message: unknown) => void,
): Promise<void> {
  try {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      readSafely(read, value);
    }
  } catch {
    // The stream failed; X sees the same failure on its own branch.
  }
}

function readSafely(read: (message: unknown) => void, message: unknown): void {
  try {
    read(message);
  } catch {
    // Skip this one.
  }
}

function readRouter(router: unknown, onResponse: ServerResponseHandler): void {
  const data = isObject(router) ? router.dehydratedData : undefined;
  if (!isObject(data)) {
    log("none keys=");
    return;
  }
  const early = data[MESSAGES_KEY];
  const messages: unknown[] = Array.isArray(early) ? early : [];
  const stream = branchStream(data);
  if (!Array.isArray(early) && stream === null) {
    log(`none keys=${Object.keys(data).join(",")}`);
    return;
  }
  log(`found before=${messages.length} stream=${stream !== null}`);
  const read = createServerMessageReader(onResponse);
  for (const message of messages) {
    readSafely(read, message);
  }
  if (stream !== null) {
    void readAll(stream, read);
  }
}

/**
 * Calls `callback` with the value of target[key]: now if it has one, otherwise as soon as it is
 * assigned. By then it is an ordinary property again, as after a plain assignment.
 */
function onAssigned(target: object, key: string, callback: (value: unknown) => void): void {
  const existing = Object.getOwnPropertyDescriptor(target, key);
  if (existing?.value !== undefined) {
    callback(existing.value);
    return;
  }
  if (existing !== undefined && (!existing.configurable || !existing.writable)) {
    return; // someone else's accessor or a fixed value: not ours to replace.
  }
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: existing?.enumerable ?? false,
    get: () => undefined,
    set(value: unknown) {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: existing?.enumerable ?? true,
        writable: true,
        value,
      });
      try {
        callback(value);
      } catch {
        // Never affect X.
      }
    },
  });
}

/** Reports the GraphQL results embedded in the page. Call before the page's own scripts run. */
export function watchServerData(onResponse: ServerResponseHandler): void {
  onAssigned(window, BOOTSTRAP_KEY, (bootstrap) => {
    if (isObject(bootstrap)) {
      onAssigned(bootstrap, ROUTER_KEY, (router) => readRouter(router, onResponse));
    }
  });
}
