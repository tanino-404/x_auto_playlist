import { describe, expect, it } from "vitest";
import { extractQueryIds } from "@/lib/post-actions";
import {
  classifyResponse,
  clientLanguage,
  extractXWebQueryIds,
  hasAllQueryIds,
} from "@/lib/post-actions/logic";
import { X_WEB_IDS, X_WEB_SOURCE } from "./x-web-source";

const EXPECTED = {
  FavoriteTweet: "lI07N6Otwv1PhnEgXILM7A",
  UnfavoriteTweet: "ZYKSe-w7KEslx3JhSIk5LA",
  CreateBookmark: "aoDbu3RHznuiSkQ9aNM67Q",
  DeleteBookmark: "Wlmlj2-xzyS1GN3a6cj-mQ",
  CreateRetweet: "ojPdsZsimiJrUGLR1sjUtA",
  DeleteRetweet: "iQtK4dl5hBmXewYZuEOKVw",
} as const;

/** Mimics main.*.js: one webpack module per GraphQL operation. */
function bundle(order: "forward" | "reverse"): string {
  const modules = Object.entries(EXPECTED).map(([operation, queryId], index) => {
    const pair =
      order === "forward"
        ? `queryId:"${queryId}",operationName:"${operation}"`
        : `operationName:"${operation}",queryId:"${queryId}"`;
    return `${99799 + index}(e){e.exports={${pair},operationType:"mutation",metadata:{featureSwitches:[],fieldToggles:[]}}}`;
  });
  return [
    "n.d(t,{a:()=>r});",
    `12(e){e.exports={queryId:"HOMEqid",operationName:"HomeTimeline",operationType:"query"}}`,
    ...modules,
    `13(e){e.exports={queryId:"TWEETqid",operationName:"CreateTweet",operationType:"mutation"}}`,
  ].join(",");
}

describe("extractQueryIds", () => {
  it("finds the six post-action mutations (queryId first)", () => {
    const ids = extractQueryIds(bundle("forward"));
    expect(ids).toEqual(EXPECTED);
    expect(hasAllQueryIds(ids)).toBe(true);
  });

  it("finds them when operationName comes first", () => {
    expect(extractQueryIds(bundle("reverse"))).toEqual(EXPECTED);
  });

  it("ignores other operations and returns a partial result", () => {
    const source =
      `a(e){e.exports={queryId:"x1",operationName:"CreateTweet"}},` +
      `b(e){e.exports={queryId:"lI07N6Otwv1PhnEgXILM7A",operationName:"FavoriteTweet"}}`;
    const ids = extractQueryIds(source);
    expect(ids).toEqual({ FavoriteTweet: "lI07N6Otwv1PhnEgXILM7A" });
    expect(hasAllQueryIds(ids)).toBe(false);
  });

  it("does not match a longer operation name", () => {
    expect(extractQueryIds(`{queryId:"q",operationName:"FavoriteTweetV2"}`)).toEqual({});
  });

  it("returns {} for empty input", () => {
    expect(extractQueryIds("")).toEqual({});
  });
});

describe("extractXWebQueryIds", () => {
  it("finds the four mutations in X's own source, keyed by our operation names", () => {
    const ids = extractXWebQueryIds(X_WEB_SOURCE);
    expect(ids).toEqual(X_WEB_IDS);
    expect(hasAllQueryIds(ids)).toBe(true); // Bookmarks are not needed.
  });

  it("accepts other quotes, spaces and a filled metadata", () => {
    const double = X_WEB_SOURCE.replaceAll("`", '"').replaceAll("metadata:{}", "metadata: { }");
    expect(extractXWebQueryIds(double)).toEqual(X_WEB_IDS);
    const filled = X_WEB_SOURCE.replaceAll("`", "'").replaceAll(
      "metadata:{}",
      "metadata:{connection:[{count:null,name:'x'}],live:{a:{b:1}}}",
    );
    expect(extractXWebQueryIds(filled)).toEqual(X_WEB_IDS);
  });

  it.each([
    ["a query", "params:{id:`q`,metadata:{},name:`FavoriteTweet`,operationKind:`query`,text:null}"],
    ["another name", "params:{id:`q`,metadata:{},name:`FavoriteTweetX`,operationKind:`mutation`}"],
    ["an inherited key", "params:{id:`q`,metadata:{},name:`toString`,operationKind:`mutation`}"],
    ["mixed quotes", "params:{id:`q',metadata:{},name:`FavoriteTweet`,operationKind:`mutation`}"],
    ["no id", "params:{id:null,metadata:{},name:`FavoriteTweet`,operationKind:`mutation`}"],
    ["the old client", `{queryId:"q",operationName:"FavoriteTweet",operationType:"mutation"}`],
    ["empty", ""],
  ])("ignores %s", (_label, source) => {
    expect(extractXWebQueryIds(source)).toEqual({});
  });

  it("never pairs an id with the name of the next request", () => {
    const source =
      "params:{id:`other`,metadata:{},text:null}},params:{id:`right`,metadata:{},name:`CreateRetweet`,operationKind:`mutation`}";
    expect(extractXWebQueryIds(source)).toEqual({ CreateRetweet: "right" });
  });

  it("does not mix the two clients' formats", () => {
    expect(extractQueryIds(X_WEB_SOURCE)).toEqual({});
  });
});

describe("classifyResponse", () => {
  it("x-web: 200 needs data; the old client is unchanged", () => {
    expect(classifyResponse(200, { data: { favorite_tweet: "Done" } }, "x-web")).toEqual({
      ok: true,
    });
    for (const body of [{}, { data: null }]) {
      expect(classifyResponse(200, body, "x-web")).toEqual({
        ok: false,
        reason: "unknown",
        status: 200,
      });
      expect(classifyResponse(200, body)).toEqual({ ok: true });
    }
  });
});

describe("clientLanguage", () => {
  it("uses the first two letters of navigator.language, defaulting to ja", () => {
    expect(clientLanguage("ja-JP")).toBe("ja");
    expect(clientLanguage("en-US")).toBe("en");
    expect(clientLanguage("")).toBe("ja");
    expect(clientLanguage(undefined)).toBe("ja");
  });
});
