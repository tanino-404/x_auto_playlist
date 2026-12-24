import { describe, expect, it, vi } from "vitest";
import { createPageLayout, MAX_REAPPLICATIONS } from "@/lib/layout";

/** Minimal fake Document: just enough of documentElement.style for createPageLayout(). */
function createFakeDocument(fullscreenElement: { tagName: string } | null = null) {
  const properties = new Map<string, { value: string; priority: string }>();
  const style = {
    setProperty: vi.fn((name: string, value: string, priority = "") => {
      properties.set(name, { value, priority });
    }),
    removeProperty: vi.fn((name: string) => {
      properties.delete(name);
    }),
    getPropertyValue: (name: string) => properties.get(name)?.value ?? "",
    getPropertyPriority: (name: string) => properties.get(name)?.priority ?? "",
  };
  const listeners = new Set<() => void>();
  const fake = {
    documentElement: { style },
    fullscreenElement,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  return Object.assign(fake as unknown as Document, {
    properties,
    setFullscreen(element: { tagName: string } | null) {
      fake.fullscreenElement = element;
      for (const listener of listeners) {
        listener();
      }
    },
  });
}

/** Fake MutationObserver: `mutate()` plays the part of a style attribute change. */
function createFakeObserver() {
  let callback = () => {};
  let observing = false;
  const observe = vi.fn(() => {
    observing = true;
  });
  class FakeObserver {
    constructor(onMutation: () => void) {
      callback = onMutation;
    }
    observe = observe;
    disconnect() {
      observing = false;
    }
    takeRecords() {
      return [];
    }
  }
  return {
    Observer: FakeObserver as unknown as typeof MutationObserver,
    observe,
    mutate() {
      if (observing) {
        callback();
      }
    },
  };
}

const OWN_HOST = { tagName: "X-AUTO-PLAYLIST" };
const WIDTH = { value: "calc(100% - 360px)", priority: "important" };

function setup() {
  const doc = createFakeDocument();
  const observer = createFakeObserver();
  const layout = createPageLayout(doc, observer.Observer);
  return { doc, observer, layout };
}

describe("createPageLayout", () => {
  it("apply(width) sets an !important calc() width", () => {
    const doc = createFakeDocument();
    const layout = createPageLayout(doc);

    layout.apply(360);

    const style = doc.documentElement.style;
    expect(style.setProperty).toHaveBeenCalledWith("width", "calc(100% - 360px)", "important");
    expect(style.removeProperty).not.toHaveBeenCalled();
  });

  it("apply(null) removes the width override", () => {
    const doc = createFakeDocument();
    const layout = createPageLayout(doc);

    layout.apply(360);
    layout.apply(null);

    expect(doc.documentElement.style.removeProperty).toHaveBeenCalledWith("width");
  });

  it("dispose() removes the width override", () => {
    const doc = createFakeDocument();
    const layout = createPageLayout(doc);

    layout.apply(360);
    layout.dispose();

    expect(doc.documentElement.style.removeProperty).toHaveBeenCalledWith("width");
  });

  it("does not touch the width while our own fullscreen container is active", () => {
    const doc = createFakeDocument({ tagName: "X-AUTO-PLAYLIST" });
    const layout = createPageLayout(doc);

    layout.apply(360);

    expect(doc.documentElement.style.setProperty).not.toHaveBeenCalled();
    expect(doc.documentElement.style.removeProperty).not.toHaveBeenCalled();
  });

  it("still applies width when a different element (e.g. X's own video) is fullscreen", () => {
    const doc = createFakeDocument({ tagName: "VIDEO" });
    const layout = createPageLayout(doc);

    layout.apply(360);

    expect(doc.documentElement.style.setProperty).toHaveBeenCalledWith(
      "width",
      "calc(100% - 360px)",
      "important",
    );
  });
});

describe("createPageLayout: keeping the width", () => {
  it("watches only the style attribute of the root element", () => {
    const { doc, observer, layout } = setup();

    layout.apply(360);

    expect(observer.observe).toHaveBeenCalledWith(doc.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
  });

  it("restores a lost width and leaves other properties alone", () => {
    const { doc, observer, layout } = setup();
    layout.apply(360);

    // X's startup replaces the whole style attribute.
    doc.properties.clear();
    doc.properties.set("--x-cookie-banner-clearance", { value: "0px", priority: "" });
    observer.mutate();

    expect(doc.properties.get("width")).toEqual(WIDTH);
    expect(doc.properties.get("--x-cookie-banner-clearance")?.value).toBe("0px");
  });

  it("restores a changed value or a dropped priority", () => {
    const { doc, observer, layout } = setup();
    layout.apply(360);

    doc.properties.set("width", { value: "100%", priority: "important" });
    observer.mutate();
    expect(doc.properties.get("width")).toEqual(WIDTH);

    doc.properties.set("width", { value: WIDTH.value, priority: "" });
    observer.mutate();
    expect(doc.properties.get("width")).toEqual(WIDTH);
  });

  it("does not write again after its own write, even if the value is normalised", () => {
    const { doc, observer, layout } = setup();
    const style = doc.documentElement.style;
    vi.mocked(style.setProperty).mockImplementation((name, _value, priority = "") => {
      doc.properties.set(name, { value: "calc(-360px + 100%)", priority: priority ?? "" });
    });

    layout.apply(360);
    observer.mutate();
    observer.mutate();

    expect(style.setProperty).toHaveBeenCalledTimes(1);
  });

  it("gives up after MAX_REAPPLICATIONS until the next apply()", () => {
    const { doc, observer, layout } = setup();
    layout.apply(360);

    for (let i = 0; i < MAX_REAPPLICATIONS + 5; i++) {
      doc.properties.clear();
      observer.mutate();
    }
    expect(doc.documentElement.style.setProperty).toHaveBeenCalledTimes(MAX_REAPPLICATIONS + 1);

    layout.apply(360);
    doc.properties.clear();
    observer.mutate();
    expect(doc.properties.get("width")).toEqual(WIDTH);
  });

  it.each(["apply(null)", "dispose()"])("stops restoring after %s", (how) => {
    const { doc, observer, layout } = setup();
    layout.apply(360);

    if (how === "dispose()") {
      layout.dispose();
    } else {
      layout.apply(null);
    }
    observer.mutate();
    doc.setFullscreen(null);

    expect(doc.properties.has("width")).toBe(false);
    expect(doc.documentElement.style.setProperty).toHaveBeenCalledTimes(1);
  });

  it("restores a width lost during our fullscreen only after leaving it", () => {
    const { doc, observer, layout } = setup();
    layout.apply(360);

    doc.setFullscreen(OWN_HOST);
    doc.properties.clear();
    observer.mutate();
    expect(doc.properties.has("width")).toBe(false);

    doc.setFullscreen(null);
    expect(doc.properties.get("width")).toEqual(WIDTH);
  });

  it("applies a width requested during our fullscreen after leaving it", () => {
    const { doc, layout } = setup();
    doc.setFullscreen(OWN_HOST);

    layout.apply(360);
    expect(doc.properties.has("width")).toBe(false);

    doc.setFullscreen(null);
    expect(doc.properties.get("width")).toEqual(WIDTH);
  });

  it("removes the width after leaving fullscreen if the panel was closed during it", () => {
    const { doc, layout } = setup();
    layout.apply(360);

    doc.setFullscreen(OWN_HOST);
    layout.apply(null);
    expect(doc.properties.get("width")).toEqual(WIDTH);

    doc.setFullscreen(null);
    expect(doc.properties.has("width")).toBe(false);
  });
});
