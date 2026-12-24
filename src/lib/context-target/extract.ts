// Pure post-id extraction for right-click "add" (docs/architecture.md §6.4).
// Works on a minimal element-like interface so it can be unit tested without a DOM.
//
// Old client: <article data-testid="tweet"> with the post's own link around a <time>.
// Rewritten client (2026-12): <div role="article" data-href="/user/status/ID"> around an
// <article role="none">; no data-testid and no <time>.

/** The subset of Element that the extraction needs. */
export interface ElementLike {
  readonly parentElement: ElementLike | null;
  getAttribute(name: string): string | null;
  closest(selector: string): ElementLike | null;
  querySelectorAll(selector: string): Iterable<ElementLike>;
}

/** Posts of the old client. */
export const ARTICLE_SELECTORS = [
  'article[data-testid="tweet"]',
  'article[role="article"]',
] as const;
/**
 * Post wrapper of the rewritten client. The role is not part of the selector: X's scripts use
 * role="article" for timeline posts but role="link" for compact (embedded) ones.
 */
export const WRAPPER_SELECTOR = '[data-href*="/status/"]';
/** A post without a wrapper: the main post of a status page, judging by X's scripts. */
export const PLAIN_ARTICLE_SELECTOR = "article";
export const STATUS_LINK_SELECTOR = 'a[href*="/status/"]';
/** Quoted posts are rendered inside a div[role="link"] within the outer article. */
export const QUOTE_SELECTOR = 'div[role="link"]';

const STATUS_ID_PATTERN = /\/status\/(\d+)/;

/** "/user/status/123/photo/1" → "123". */
export function postIdFromHref(href: string | null): string | null {
  if (href === null) {
    return null;
  }
  return STATUS_ID_PATTERN.exec(href)?.[1] ?? null;
}

/** `target` and its ancestors that match `selector`, innermost first. */
function matchingAncestors(target: ElementLike | null, selector: string): ElementLike[] {
  const found: ElementLike[] = [];
  let match = target?.closest(selector) ?? null;
  while (match !== null) {
    found.push(match);
    match = match.parentElement?.closest(selector) ?? null;
  }
  return found;
}

/**
 * The element of the post that contains `target`, or null. When posts are nested (a quote), this
 * is the outermost one: quotes are part of the post the user sees in the timeline.
 */
export function findArticle(target: ElementLike): ElementLike | null {
  for (const selector of ARTICLE_SELECTORS) {
    const article = target.closest(selector);
    if (article !== null) {
      return article;
    }
  }
  // A plain article only counts when it has an id of its own, i.e. not merely embedded posts, and
  // is not just the inner element of a wrapper.
  const wrapper = matchingAncestors(target, WRAPPER_SELECTOR).at(-1) ?? null;
  const outside = wrapper === null ? target : wrapper.parentElement;
  const article = matchingAncestors(outside, PLAIN_ARTICLE_SELECTOR).findLast(
    (candidate) => extractPostId(candidate) !== null,
  );
  return article ?? wrapper;
}

function isInside(el: ElementLike, container: ElementLike): boolean {
  let node = el.parentElement;
  while (node !== null) {
    if (node === container) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

/** True when `el` sits inside a quoted post (old or new markup) that is itself inside `article`. */
function isInsideQuote(el: ElementLike, article: ElementLike): boolean {
  return [QUOTE_SELECTOR, WRAPPER_SELECTOR].some((selector) => {
    const quote = el.closest(selector);
    return quote !== null && isInside(quote, article);
  });
}

/**
 * Post id of `article`: its own data-href (new client) wins; then the status link wrapping a
 * <time> (the post's own timestamp); otherwise the first status link that is not inside a quoted
 * post.
 */
export function extractPostId(article: ElementLike): string | null {
  const ownId = postIdFromHref(article.getAttribute("data-href"));
  if (ownId !== null) {
    return ownId;
  }
  for (const time of article.querySelectorAll("time")) {
    const link = time.closest(STATUS_LINK_SELECTOR);
    if (link === null || isInsideQuote(link, article)) {
      continue;
    }
    const id = postIdFromHref(link.getAttribute("href"));
    if (id !== null) {
      return id;
    }
  }
  for (const link of article.querySelectorAll(STATUS_LINK_SELECTOR)) {
    if (isInsideQuote(link, article)) {
      continue;
    }
    const id = postIdFromHref(link.getAttribute("href"));
    if (id !== null) {
      return id;
    }
  }
  return null;
}
