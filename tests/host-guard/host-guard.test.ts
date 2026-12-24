import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepHostAttached, MAX_REATTACHMENTS } from "@/lib/host-guard";

// Minimal fake DOM: a document with <html> and <body>, and an observer that is run by hand.
class FakeNode {
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  constructor(readonly name: string) {}
  get isConnected(): boolean {
    return this.name === "#document" || (this.parent?.isConnected ?? false);
  }
  append(child: FakeNode): void {
    child.remove();
    child.parent = this;
    this.children.push(child);
    changed.add(this);
  }
  remove(): void {
    if (this.parent !== null) {
      this.parent.children = this.parent.children.filter((node) => node !== this);
      changed.add(this.parent);
      this.parent = null;
    }
  }
}

class FakeDocument extends FakeNode {
  get documentElement(): FakeNode | null {
    return this.children[0] ?? null;
  }
  get body(): FakeNode | null {
    return this.documentElement?.children.find((node) => node.name === "body") ?? null;
  }
}

class FakeObserver {
  readonly targets = new Map<FakeNode, MutationObserverInit>();
  constructor(readonly callback: () => void) {
    observers.push(this);
  }
  observe(target: FakeNode, options: MutationObserverInit): void {
    this.targets.set(target, options);
  }
  disconnect(): void {
    this.targets.clear();
  }
}

let changed = new Set<FakeNode>();
let observers: FakeObserver[] = [];
let doc: FakeDocument;
let host: FakeNode;

/** Delivers pending changes the way the browser does, until nothing more happens. */
function flush(): void {
  for (let round = 0; changed.size > 0; round++) {
    if (round > 1000) {
      throw new Error("endless loop");
    }
    const nodes = changed;
    changed = new Set();
    for (const observer of observers) {
      if ([...nodes].some((node) => observer.targets.has(node))) {
        observer.callback();
      }
    }
  }
}

function currentBody(): FakeNode {
  const body = doc.body;
  if (body === null) {
    throw new Error("no body");
  }
  return body;
}

const guard = () => keepHostAttached(host as unknown as HTMLElement);

beforeEach(() => {
  observers = [];
  doc = new FakeDocument("#document");
  const html = new FakeNode("html");
  doc.append(html);
  html.append(new FakeNode("body"));
  host = new FakeNode("host");
  currentBody().append(host);
  changed = new Set();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("MutationObserver", FakeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("keepHostAttached", () => {
  it("appends the host again after it was removed from <body>", () => {
    guard();
    host.remove();
    flush();
    expect(host.parent).toBe(currentBody());
    host.remove();
    flush();
    expect(host.parent).toBe(currentBody());
  });

  it("leaves a connected host alone", () => {
    guard();
    const sibling = new FakeNode("div");
    currentBody().append(sibling);
    flush();
    expect(currentBody().children).toEqual([host, sibling]);
  });

  it("follows a replaced <body>, also when the new one arrives later", () => {
    guard();
    currentBody().remove();
    flush();
    expect(host.isConnected).toBe(false);
    doc.documentElement?.append(new FakeNode("body"));
    flush();
    expect(host.parent).toBe(currentBody());
    // The new <body> is watched as well.
    host.remove();
    flush();
    expect(host.parent).toBe(currentBody());
  });

  it("follows a replaced <html>", () => {
    guard();
    doc.documentElement?.remove();
    const html = new FakeNode("html");
    html.append(new FakeNode("body"));
    doc.append(html);
    flush();
    expect(host.parent).toBe(currentBody());
  });

  it("never observes a subtree", () => {
    guard();
    const options = observers.flatMap((observer) => [...observer.targets.values()]);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((option) => option.childList === true && !option.subtree)).toBe(true);
  });

  it("gives up after the limit", () => {
    guard();
    for (let i = 0; i < MAX_REATTACHMENTS; i++) {
      host.remove();
      flush();
      expect(host.isConnected).toBe(true);
    }
    host.remove();
    flush();
    expect(host.isConnected).toBe(false);
    expect(observers.every((observer) => observer.targets.size === 0)).toBe(true);
  });

  it("does not undo a removal after dispose, even with a change still pending", () => {
    const dispose = guard();
    host.remove();
    dispose();
    flush();
    for (const observer of observers) {
      observer.callback();
    }
    expect(host.isConnected).toBe(false);
  });
});
