import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, translate } from "@/lib/i18n";
import { initStore } from "@/lib/store";

const SAVE_WAIT_MS = 1000;

function fakeArea() {
  return {
    get: vi.fn(async () => ({})),
    set: vi.fn((_items: Record<string, unknown>): Promise<void> => Promise.resolve()),
  };
}

function fakeChrome() {
  return {
    runtime: { id: "abc" as string | undefined },
    storage: { local: fakeArea(), session: fakeArea() } as
      | { local: ReturnType<typeof fakeArea>; session: ReturnType<typeof fakeArea> }
      | undefined,
  };
}

let fake: ReturnType<typeof fakeChrome>;
let local: ReturnType<typeof fakeArea>;

beforeEach(() => {
  vi.useFakeTimers();
  fake = fakeChrome();
  local = fake.storage?.local ?? fakeArea();
  vi.stubGlobal("chrome", fake);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  initI18n(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saving", () => {
  it("saves while the extension is alive", async () => {
    const store = await initStore();
    store.setPanelOpen(true);
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect(local.set).toHaveBeenCalledTimes(1);
    expect(local.set).toHaveBeenCalledWith({
      uiPrefs: expect.objectContaining({ panelOpen: true }),
    });
  });

  it("warns when saving fails while the extension is alive", async () => {
    const store = await initStore();
    const error = new Error("quota");
    local.set.mockRejectedValueOnce(error);
    store.setPanelOpen(true);
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect(console.warn).toHaveBeenCalledWith(
      'x-auto-playlist: failed to save "uiPrefs" to chrome.storage.local',
      error,
    );
  });

  it("does not save once the extension is lost", async () => {
    const store = await initStore();
    store.setPanelOpen(true);
    fake.runtime.id = undefined;
    fake.storage = undefined;
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect(local.set).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("swallows a synchronous throw when the extension is lost while saving", async () => {
    const store = await initStore();
    local.set.mockImplementationOnce(() => {
      fake.runtime.id = undefined;
      throw new Error("Extension context invalidated.");
    });
    store.setPanelOpen(true);
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect(local.set).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe("markExtensionStale", () => {
  it("sets extensionStale and shows the notice only once", async () => {
    const store = await initStore();
    expect(store.extensionStale.value).toBe(false);
    expect(store.notice.value).toBeNull();

    store.updateSettings({ language: "en" });
    store.markExtensionStale();
    expect(store.extensionStale.value).toBe(true);
    expect(store.notice.value).toMatchObject({
      kind: "info",
      text: translate("en", "panel.banner.stale"),
    });

    store.setNotice(null);
    store.markExtensionStale();
    expect(store.notice.value).toBeNull();
  });
});
