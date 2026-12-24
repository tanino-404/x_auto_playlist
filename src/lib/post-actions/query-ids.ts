// Query ids known in this tab, per X client, and their chrome.storage.session form (F-4C).

import {
  hasAllQueryIds,
  isValidQueryId,
  type LearnedQueryId,
  operationNameFor,
  type QueryIds,
} from "@/lib/post-actions/logic";
import type { PostActionOperation, XClient } from "@/shared/constants";
import { POST_ACTION_OPERATIONS } from "@/shared/constants";

/** Higher wins. An observed id is what X itself just used; a cached one may be older. */
const RANK = { cache: 0, script: 1, observed: 2 } as const;
export type QueryIdSource = keyof typeof RANK;

export interface KnownQueryId extends LearnedQueryId {
  source: QueryIdSource;
  /** Script the id was found in; "" when it was only observed (such ids are not cached). */
  url: string;
}

export type ClientQueryIds = Partial<Record<PostActionOperation, KnownQueryId>>;
export type KnownQueryIds = Readonly<Record<XClient, ClientQueryIds>>;

export const NO_QUERY_IDS: KnownQueryIds = { legacy: {}, "x-web": {} };

/** Adds one id. Returns `known` itself when nothing changed. */
export function addQueryId(
  known: KnownQueryIds,
  client: XClient,
  operation: PostActionOperation,
  added: { queryId: string; source: QueryIdSource; url: string },
): KnownQueryIds {
  const name = operationNameFor(client, operation);
  if (name === null) {
    return known;
  }
  const current = known[client][operation];
  let next: KnownQueryId = { client, name, ...added };
  if (current !== undefined) {
    if (added.source === "observed") {
      if (current.source === "observed" && current.queryId === added.queryId) {
        return known;
      }
      next = { ...next, url: current.url };
    } else if (RANK[added.source] <= RANK[current.source]) {
      if (current.url !== "" || current.queryId !== added.queryId) {
        return known;
      }
      next = { ...current, url: added.url }; // The observed id is now confirmed by a script.
    }
  }
  return { ...known, [client]: { ...known[client], [operation]: next } };
}

export function isComplete(ids: ClientQueryIds): boolean {
  return hasAllQueryIds(ids);
}

/** One cached id. It is valid only while the page has loaded the script it was found in. */
export interface CachedQueryId {
  client: XClient;
  operation: PostActionOperation;
  queryId: string;
  url: string;
}

function parseEntry(value: unknown): CachedQueryId | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { client, operation, queryId, url } = value as Record<string, unknown>;
  const known = POST_ACTION_OPERATIONS.find((name) => name === operation);
  return (client === "legacy" || client === "x-web") &&
    known !== undefined &&
    typeof queryId === "string" &&
    isValidQueryId(queryId) &&
    typeof url === "string" &&
    url !== ""
    ? { client, operation: known, queryId, url }
    : null;
}

/** Reads the stored value; also the form used up to v1.1.2 ({ bundleUrl, ids }, old client). */
export function parseCache(stored: unknown): CachedQueryId[] {
  if (typeof stored !== "object" || stored === null) {
    return [];
  }
  const { entries, bundleUrl, ids } = stored as Record<string, unknown>;
  const raw: unknown[] = Array.isArray(entries)
    ? entries
    : typeof ids === "object" && ids !== null
      ? Object.entries(ids as QueryIds).map(([operation, queryId]) => ({
          client: "legacy",
          operation,
          queryId,
          url: bundleUrl,
        }))
      : [];
  return raw.map(parseEntry).filter((entry) => entry !== null);
}

/** The value to store: every id found in a script, plus the cached ones not replaced by them. */
export function serializeCache(
  known: KnownQueryIds,
  cached: CachedQueryId[],
): { entries: CachedQueryId[] } {
  const entries: CachedQueryId[] = [];
  for (const client of ["legacy", "x-web"] as const) {
    for (const operation of POST_ACTION_OPERATIONS) {
      const id = known[client][operation];
      if (id !== undefined && id.url !== "") {
        entries.push({ client, operation, queryId: id.queryId, url: id.url });
        continue;
      }
      const old = cached.find((e) => e.client === client && e.operation === operation);
      if (old !== undefined) {
        entries.push(old);
      }
    }
  }
  return { entries };
}
