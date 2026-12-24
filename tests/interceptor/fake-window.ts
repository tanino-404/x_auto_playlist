/** `window` whose postMessage clones and delivers later, as in the browser. */
export class FakeWindow extends EventTarget {
  posted: unknown[] = [];

  postMessage(data: unknown) {
    const copy = structuredClone(data);
    this.posted.push(copy);
    queueMicrotask(() => this.receive(copy, this));
  }

  receive(data: unknown, source: unknown) {
    this.dispatchEvent(Object.assign(new Event("message"), { data, source }));
  }
}

// Taken before any test installs fake timers.
const realSetTimeout = setTimeout;

/** Lets pending promises and posted messages settle. */
export const settle = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));
