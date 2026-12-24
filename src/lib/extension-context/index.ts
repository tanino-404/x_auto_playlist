// Tells whether this content script still belongs to a running extension. After an extension
// update, tabs that were not reloaded keep the old script, but its chrome.* APIs are gone.
//
// Deliberately not WXT's ctx.isInvalid / ctx.setInterval: merely reading ctx.isInvalid in an
// orphaned script aborts the context, which unmounts our UI and with it the playing video.
// Playback does not need chrome.*, so an old tab may keep playing until the user reloads it.

export const EXTENSION_CHECK_INTERVAL_MS = 2000;

/** False once the extension was updated, reloaded or removed. Never throws. */
export function isExtensionAlive(): boolean {
  try {
    // chrome.runtime itself can be undefined in an orphaned script, whatever the types say.
    return Boolean(globalThis.chrome?.runtime?.id);
  } catch {
    return false;
  }
}

/** Calls `onLost` once when the extension context is lost, then stops. Returns a stop function. */
export function watchExtensionContext(onLost: () => void): () => void {
  const timer = setInterval(() => {
    if (!isExtensionAlive()) {
      clearInterval(timer);
      onLost();
    }
  }, EXTENSION_CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
}
