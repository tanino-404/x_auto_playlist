import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXTENSION_CHECK_INTERVAL_MS,
  isExtensionAlive,
  watchExtensionContext,
} from "@/lib/extension-context";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("isExtensionAlive", () => {
  it("is true while chrome.runtime.id exists", () => {
    vi.stubGlobal("chrome", { runtime: { id: "abc" } });
    expect(isExtensionAlive()).toBe(true);
  });

  it.each([
    ["runtime.id is undefined", { runtime: { id: undefined } }],
    ["runtime is undefined", {}],
    ["chrome is undefined", undefined],
  ])("is false when %s", (_name, chrome) => {
    vi.stubGlobal("chrome", chrome);
    expect(isExtensionAlive()).toBe(false);
  });

  it("is false when reading the id throws", () => {
    vi.stubGlobal("chrome", {
      get runtime() {
        throw new Error("Extension context invalidated.");
      },
    });
    expect(isExtensionAlive()).toBe(false);
  });
});

describe("watchExtensionContext", () => {
  it("calls onLost once, then stops", () => {
    const runtime: { id: string | undefined } = { id: "abc" };
    vi.stubGlobal("chrome", { runtime });
    const onLost = vi.fn();
    watchExtensionContext(onLost);
    vi.advanceTimersByTime(EXTENSION_CHECK_INTERVAL_MS * 3);
    expect(onLost).not.toHaveBeenCalled();

    runtime.id = undefined;
    vi.advanceTimersByTime(EXTENSION_CHECK_INTERVAL_MS);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(EXTENSION_CHECK_INTERVAL_MS * 3);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("does not call onLost after it was stopped", () => {
    vi.stubGlobal("chrome", {});
    const onLost = vi.fn();
    watchExtensionContext(onLost)();
    vi.advanceTimersByTime(EXTENSION_CHECK_INTERVAL_MS * 3);
    expect(onLost).not.toHaveBeenCalled();
  });
});
