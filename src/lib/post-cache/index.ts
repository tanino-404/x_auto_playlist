// postId → ParsedPost for every post seen in this tab (docs/architecture.md §4).
// Source for right-click "add" without sending requests of our own (design principle 7).
// A Map keeps insertion order; re-inserting on access makes it an LRU.
// Alias ids (reposts) resolve to their post and live exactly as long as it does.

import { POST_CACHE_LIMIT } from "@/shared/constants";
import type { ParsedPost } from "@/shared/types";

export interface PostCache {
  put(post: ParsedPost): void;
  /** Looks up a post by its own id, then by an alias id. */
  get(postId: string): ParsedPost | undefined;
  size(): number;
}

export function createPostCache(limit: number = POST_CACHE_LIMIT): PostCache {
  const max = Math.max(1, Math.floor(limit));
  const map = new Map<string, ParsedPost>();
  const postIdByAlias = new Map<string, string>();
  const aliasesByPostId = new Map<string, Set<string>>();

  function addAliases(postId: string, aliasIds: readonly string[]): void {
    for (const alias of aliasIds) {
      const previous = postIdByAlias.get(alias);
      if (previous !== undefined && previous !== postId) {
        aliasesByPostId.get(previous)?.delete(alias);
      }
      postIdByAlias.set(alias, postId);
      const aliases = aliasesByPostId.get(postId) ?? new Set<string>();
      aliases.add(alias);
      aliasesByPostId.set(postId, aliases);
    }
  }

  function dropAliases(postId: string): void {
    for (const alias of aliasesByPostId.get(postId) ?? []) {
      postIdByAlias.delete(alias);
    }
    aliasesByPostId.delete(postId);
  }

  return {
    put(post) {
      if (map.has(post.postId)) {
        map.delete(post.postId);
      }
      map.set(post.postId, post);
      addAliases(post.postId, post.aliasIds ?? []);
      while (map.size > max) {
        const oldest = map.keys().next();
        if (oldest.done) {
          break;
        }
        map.delete(oldest.value);
        dropAliases(oldest.value);
      }
    },
    get(id) {
      const postId = map.has(id) ? id : postIdByAlias.get(id);
      if (postId === undefined) {
        return undefined;
      }
      const post = map.get(postId);
      if (post !== undefined) {
        map.delete(postId);
        map.set(postId, post);
      }
      return post;
    },
    size() {
      return map.size;
    },
  };
}
