import { describe, expect, it } from "vitest";
import { GRAPHQL_URL_PATTERN } from "@/shared/constants";

// The pattern is matched against the path of a URL, not the whole URL.
describe("GRAPHQL_URL_PATTERN", () => {
  it.each(["/i/api/graphql/AbC123/HomeTimeline", "/graphql/AbC123/HomeTimeline"])(
    "extracts the operation name from %s",
    (path) => {
      expect(GRAPHQL_URL_PATTERN.exec(path)?.[1]).toBe("HomeTimeline");
    },
  );

  it.each(["/i/api/1.1/some/other/endpoint.json", "/proxy/graphql/AbC123/HomeTimeline"])(
    "does not match %s",
    (path) => {
      expect(GRAPHQL_URL_PATTERN.test(path)).toBe(false);
    },
  );
});
