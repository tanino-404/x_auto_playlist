// Split view instead of an overlay (docs/architecture.md §7.1, requirements F-10 / F-19).
// Pushes x.com's own document to the left by the panel's width, instead of drawing the panel
// on top of it. x.com's layout is centered / fluid, so shrinking `html`'s width is enough for
// it to re-flow on its own (it falls back to its own narrow-viewport layout when squeezed).

import { UI_HOST_NAME } from "@/shared/constants";

export interface PageLayout {
  /** `panelWidthPx` is the panel's current width, or `null` while the panel is closed. */
  apply(panelWidthPx: number | null): void;
  /** Restores the document to its original width. */
  dispose(): void;
}

/**
 * Pure: the CSS `width` to give `document.documentElement`, or `null` to remove the override.
 * `viewportWidth` is not needed for the calc() itself (percentages already account for it) but
 * is kept in the signature for parity with callers that measure the viewport before calling in.
 */
export function computeDocumentWidth(
  viewportWidth: number,
  panelWidth: number | null,
): string | null {
  void viewportWidth;
  return panelWidth === null ? null : `calc(100% - ${panelWidth}px)`;
}

/** True while `doc.fullscreenElement` is our own shadow host (docs/architecture.md §7.1 / T-06). */
function isOwnFullscreen(doc: Document): boolean {
  const el = doc.fullscreenElement;
  if (!el) {
    return false;
  }
  return el.tagName.toLowerCase() === UI_HOST_NAME;
}

/** Width re-applications allowed per apply() call, so that we can never fight X endlessly. */
export const MAX_REAPPLICATIONS = 20;

/**
 * X's startup (React) can rewrite <html>'s style attribute after we have set the width, so while a
 * width is wanted we watch that attribute and set the width again when it gets lost. A replaced
 * <html> element is not followed. `Observer` is injectable for tests (node has no MutationObserver).
 */
export function createPageLayout(
  doc: Document = document,
  Observer: typeof MutationObserver | undefined = globalThis.MutationObserver,
): PageLayout {
  const root = doc.documentElement;
  let wanted: string | null = null;
  // What we last wrote: the value we asked for, and as the browser reads it back (it may
  // normalise calc()).
  let written: { value: string; readBack: string } | null = null;
  let reapplications = 0;

  const setWidth = (value: string | null) => {
    if (value === null) {
      root.style.removeProperty("width");
      written = null;
    } else {
      root.style.setProperty("width", value, "important");
      written = { value, readBack: root.style.getPropertyValue("width") };
    }
  };

  const isIntact = () =>
    written !== null &&
    written.value === wanted &&
    root.style.getPropertyValue("width") === written.readBack &&
    root.style.getPropertyPriority("width") === "important";

  /** Brings the document in line with `wanted`. Our own writes end here as no-ops. */
  const sync = () => {
    if (isOwnFullscreen(doc)) {
      return;
    }
    if (wanted === null) {
      if (written !== null) {
        setWidth(null); // The panel was closed during our fullscreen.
      }
      return;
    }
    if (isIntact()) {
      return;
    }
    if (reapplications >= MAX_REAPPLICATIONS) {
      observer?.disconnect();
      return;
    }
    reapplications++;
    setWidth(wanted);
  };

  const observer = Observer ? new Observer(sync) : null;

  return {
    apply(panelWidthPx) {
      wanted = computeDocumentWidth(0, panelWidthPx);
      reapplications = 0;
      observer?.disconnect();
      // Leaving fullscreen does not necessarily touch the style attribute, so check then as well.
      // (Adding the same listener again is a no-op.)
      doc.addEventListener("fullscreenchange", sync);
      // Our own fullscreen container already covers the whole viewport (player + panel); leave
      // the document width alone while it's active instead of fighting it.
      if (!isOwnFullscreen(doc)) {
        setWidth(wanted);
      }
      if (wanted !== null) {
        observer?.observe(root, { attributes: true, attributeFilter: ["style"] });
      }
    },
    dispose() {
      wanted = null;
      observer?.disconnect();
      doc.removeEventListener("fullscreenchange", sync);
      setWidth(null);
    },
  };
}
