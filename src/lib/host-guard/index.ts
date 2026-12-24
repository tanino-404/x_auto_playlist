// Keeps our UI host in the page. On logged-out pages X's startup (React taking over the document)
// removes unknown children of <body> about a second after load, and our host with them.
// Watches only the direct children of the document, <html> and <body>: X mutates the DOM heavily,
// so a subtree observer would run all the time.

/** Re-attachments allowed per host, so that we can never fight X's own scripts endlessly. */
export const MAX_REATTACHMENTS = 20;

/**
 * Appends `host` to <body> again whenever it gets disconnected (also when <body> itself is
 * replaced). Returns a dispose function; call it before removing the host on purpose.
 */
export function keepHostAttached(host: HTMLElement): () => void {
  let disposed = false;
  let reattachments = 0;
  let watchedRoot: HTMLElement | null = null;
  let watchedBody: HTMLElement | null = null;

  const dispose = () => {
    disposed = true;
    observer.disconnect();
  };

  const sync = () => {
    if (disposed) {
      return;
    }
    // Both can be null for a moment while the page is being replaced, whatever the DOM types say.
    const root: HTMLElement | null = document.documentElement;
    const body: HTMLElement | null = document.body;
    if (root !== watchedRoot || body !== watchedBody) {
      watchedRoot = root;
      watchedBody = body;
      observer.disconnect();
      for (const node of [document, root, body]) {
        if (node !== null) {
          observer.observe(node, { childList: true });
        }
      }
    }
    if (host.isConnected || body === null) {
      return; // Without a <body>, its arrival triggers the next run.
    }
    if (reattachments >= MAX_REATTACHMENTS) {
      dispose();
      return;
    }
    reattachments++;
    body.append(host);
  };

  const observer = new MutationObserver(sync);
  sync();
  return dispose;
}
