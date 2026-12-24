// Finds X's client scripts on the page and reads them (F-4C). Used only to learn query ids.

import type { XClient } from "@/shared/constants";

const LEGACY_PREFIX = "https://abs.twimg.com/responsive-web/client-web/";
const X_WEB_PREFIX = "https://abs.twimg.com/x-web/x-web/assets/";

/** Upper bound of files read in one scan. The x-web client is split into hundreds of files. */
export const SCAN_LIMIT = 400;

const X_WEB_CONCURRENCY = 4;

/** Which client a script URL belongs to, or null when it is not one of X's client scripts. */
export function clientOfScript(url: string): XClient | null {
  if (url.startsWith(LEGACY_PREFIX)) {
    return "legacy";
  }
  return url.startsWith(X_WEB_PREFIX) && /^[^?#]*\.js(?:$|[?#])/.test(url) ? "x-web" : null;
}

/**
 * URLs of X's client scripts the page has loaded so far. The old client lists its bundles as
 * <script src>; x-web loads files on demand, which only show up as preload links or resources.
 */
export function pageScriptUrls(): string[] {
  try {
    const scripts = Array.from(
      document.querySelectorAll<HTMLScriptElement>("script[src]"),
      (script) => script.src,
    );
    const others = [
      ...Array.from(
        document.querySelectorAll<HTMLLinkElement>(
          'link[rel="modulepreload"][href], link[rel="preload"][href]',
        ),
        (link) => link.href,
      ),
      ...performance.getEntriesByType("resource").map((entry) => entry.name),
    ];
    return [
      ...new Set([
        ...scripts.filter((url) => clientOfScript(url) !== null),
        ...others.filter((url) => clientOfScript(url) === "x-web"),
      ]),
    ];
  } catch {
    return [];
  }
}

/** main.*.js holds the old client's GraphQL operation table; scan it first. */
function mainFirst(urls: string[]): string[] {
  const isMain = (url: string) => /\/main\.[^/]*\.js/.test(url);
  return [...urls.filter(isMain), ...urls.filter((url) => !isMain(url))];
}

export interface ScriptScanner {
  /**
   * Reads the client's scripts among `urls` that were not read before in this tab, until
   * `onSource` returns true (= everything needed was found) or SCAN_LIMIT files were read.
   */
  scan(
    client: XClient,
    urls: string[],
    onSource: (url: string, source: string) => boolean,
  ): Promise<void>;
  dispose(): void;
}

export function createScriptScanner(fetchImpl: typeof fetch): ScriptScanner {
  const read = new Set<string>();
  let disposed = false;
  let current: AbortController | null = null;

  return {
    async scan(client, urls, onSource) {
      if (disposed) {
        return;
      }
      const own = [...new Set(urls)].filter((url) => clientOfScript(url) === client);
      const queue = (client === "legacy" ? mainFirst(own) : own)
        .filter((url) => !read.has(url))
        .slice(0, SCAN_LIMIT);
      const abort = new AbortController();
      current = abort;
      const init: RequestInit = {
        credentials: "omit",
        signal: abort.signal,
        // The page has already loaded these files, so they come from the HTTP cache.
        ...(client === "x-web" ? { cache: "force-cache" } : {}),
      };

      async function worker(): Promise<void> {
        while (!abort.signal.aborted) {
          const url = queue.shift();
          if (url === undefined) {
            return;
          }
          try {
            const response = await fetchImpl(url, init);
            const source = response.ok ? await response.text() : "";
            read.add(url);
            if (!abort.signal.aborted && onSource(url, source)) {
              abort.abort();
            }
          } catch {
            // Network error or aborted: not marked as read, so the next press may try it again.
          }
        }
      }

      const workers = client === "x-web" ? X_WEB_CONCURRENCY : 1;
      await Promise.all(Array.from({ length: workers }, worker));
      current = null;
    },
    dispose() {
      disposed = true;
      current?.abort();
    },
  };
}
