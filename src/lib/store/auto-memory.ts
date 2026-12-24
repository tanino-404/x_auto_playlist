// Auto lists of pages the user left, so coming back shows them again: X keeps its own data and
// sends no request on return, so the collector would have nothing to fill the list with.
// Memory only, never written to chrome.storage.

import { applyPostFlags } from "@/lib/store/playlist";
import type { PlaylistItem, PostFlags } from "@/shared/types";

export const AUTO_MEMORY_MAX_PAGES = 10;
export const AUTO_MEMORY_TTL_MS = 30 * 60_000;

export interface AutoMemory {
  /** Keeps the list as it is on leaving the page. An empty list forgets the page. */
  remember(pageKey: string, items: PlaylistItem[], now: number): void;
  /** Returns the kept list ([] when none or expired) and forgets it. */
  take(pageKey: string, now: number): PlaylistItem[];
  setPostFlags(postId: string, patch: Partial<PostFlags>): void;
}

export function createAutoMemory(): AutoMemory {
  // Insertion order = order of leaving, oldest first.
  const pages = new Map<string, { items: PlaylistItem[]; savedAt: number }>();

  function dropExpired(now: number) {
    for (const [key, page] of pages) {
      if (now - page.savedAt > AUTO_MEMORY_TTL_MS) {
        pages.delete(key);
      }
    }
  }

  return {
    remember(pageKey, items, now) {
      dropExpired(now);
      pages.delete(pageKey);
      if (items.length === 0) {
        return;
      }
      pages.set(pageKey, { items, savedAt: now });
      for (const key of pages.keys()) {
        if (pages.size <= AUTO_MEMORY_MAX_PAGES) {
          break;
        }
        pages.delete(key);
      }
    },
    take(pageKey, now) {
      dropExpired(now);
      const items = pages.get(pageKey)?.items ?? [];
      pages.delete(pageKey);
      return items;
    },
    setPostFlags(postId, patch) {
      for (const page of pages.values()) {
        page.items = applyPostFlags(page.items, postId, patch);
      }
    },
  };
}

const copyKey = (item: PlaylistItem) => `${item.postId}:${item.id}`;

/** How many times each post's media appears in `items`. */
export function countCopies(items: readonly PlaylistItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(copyKey(item), (counts.get(copyKey(item)) ?? 0) + 1);
  }
  return counts;
}

/**
 * For settings.dedupe = false: drops the incoming items that are just the restored ones fetched
 * again. Each restored copy cancels one incoming copy (`restored` is counted down), so
 * duplicates beyond those are still added as usual. A restored item the user has removed since
 * cancels nothing.
 */
export function dropRestoredCopies(
  existing: readonly PlaylistItem[],
  incoming: PlaylistItem[],
  restored: Map<string, number>,
): PlaylistItem[] {
  if (restored.size === 0) {
    return incoming;
  }
  const present = new Set(existing.map(copyKey));
  return incoming.filter((item) => {
    const key = copyKey(item);
    const left = restored.get(key);
    if (left === undefined) {
      return true;
    }
    if (left > 1) {
      restored.set(key, left - 1);
    } else {
      restored.delete(key);
    }
    return !present.has(key);
  });
}
