import { describe, expect, it } from "vitest";
import { createPostCache } from "@/lib/post-cache";
import { POST_CACHE_LIMIT } from "@/shared/constants";
import type { ParsedPost } from "@/shared/types";

const post = (postId: string): ParsedPost => ({ postId, items: [] });

describe("createPostCache", () => {
  it("stores and returns posts by id", () => {
    const cache = createPostCache();
    cache.put(post("1"));
    expect(cache.get("1")).toEqual(post("1"));
    expect(cache.get("2")).toBeUndefined();
    expect(cache.size()).toBe(1);
  });

  it("replaces an existing post without growing", () => {
    const cache = createPostCache();
    cache.put(post("1"));
    const updated: ParsedPost = { postId: "1", items: [] };
    cache.put(updated);
    expect(cache.size()).toBe(1);
    expect(cache.get("1")).toBe(updated);
  });

  it("drops the least recently used post past the limit", () => {
    const cache = createPostCache(3);
    cache.put(post("1"));
    cache.put(post("2"));
    cache.put(post("3"));
    cache.get("1"); // 1 becomes most recent → 2 is now the oldest
    cache.put(post("4"));
    expect(cache.size()).toBe(3);
    expect(cache.get("2")).toBeUndefined();
    expect(cache.get("1")).toBeDefined();
    expect(cache.get("3")).toBeDefined();
    expect(cache.get("4")).toBeDefined();
  });

  it("finds a post by an alias id, without counting the alias", () => {
    const cache = createPostCache();
    const original: ParsedPost = { postId: "1", items: [], aliasIds: ["9", "8"] };
    cache.put(original);
    expect(cache.get("9")).toBe(original);
    expect(cache.get("8")).toBe(original);
    expect(cache.size()).toBe(1);
  });

  it("prefers a post's own id over an alias", () => {
    const cache = createPostCache();
    cache.put({ postId: "1", items: [], aliasIds: ["2"] });
    cache.put(post("2"));
    expect(cache.get("2")).toEqual(post("2"));
  });

  it("keeps known aliases when a post is put again", () => {
    const cache = createPostCache();
    cache.put({ postId: "1", items: [], aliasIds: ["9"] });
    cache.put(post("1"));
    expect(cache.get("9")).toEqual(post("1"));
    cache.put({ postId: "1", items: [], aliasIds: ["8"] });
    expect(cache.get("9")?.postId).toBe("1");
    expect(cache.get("8")?.postId).toBe("1");
  });

  it("drops the aliases of an evicted post for good", () => {
    const cache = createPostCache(2);
    cache.put({ postId: "1", items: [], aliasIds: ["9"] });
    cache.put(post("2"));
    cache.put(post("3"));
    expect(cache.get("9")).toBeUndefined();
    // Putting the post again without aliases does not bring them back.
    cache.put(post("1"));
    expect(cache.get("9")).toBeUndefined();
  });

  it("counts an alias lookup as a use", () => {
    const cache = createPostCache(2);
    cache.put({ postId: "1", items: [], aliasIds: ["9"] });
    cache.put(post("2"));
    cache.get("9");
    cache.put(post("3"));
    expect(cache.get("1")).toBeDefined();
    expect(cache.get("2")).toBeUndefined();
  });

  it("defaults to POST_CACHE_LIMIT", () => {
    const cache = createPostCache();
    for (let i = 0; i < POST_CACHE_LIMIT + 10; i++) {
      cache.put(post(String(i)));
    }
    expect(cache.size()).toBe(POST_CACHE_LIMIT);
    expect(cache.get("0")).toBeUndefined();
    expect(cache.get(String(POST_CACHE_LIMIT + 9))).toBeDefined();
  });
});
