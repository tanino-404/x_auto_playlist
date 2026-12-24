import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initBridge, sendToBackground } from "@/lib/bridge";
import type { Store } from "@/lib/store";

const MESSAGE = { type: "PANEL_STATE", open: false } as const;

function fakeRuntime() {
  return {
    id: "abc" as string | undefined,
    sendMessage: vi.fn(async (_message: unknown): Promise<unknown> => ({ ok: true })),
    onMessage: { addListener: vi.fn() },
  };
}

let runtime: ReturnType<typeof fakeRuntime>;

beforeEach(() => {
  runtime = fakeRuntime();
  vi.stubGlobal("chrome", { runtime });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sendToBackground", () => {
  it("sends while the extension is alive", async () => {
    await sendToBackground(MESSAGE);
    expect(runtime.sendMessage).toHaveBeenCalledWith(MESSAGE);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("warns when sending fails while the extension is alive", async () => {
    const error = new Error("boom");
    runtime.sendMessage.mockRejectedValueOnce(error);
    await sendToBackground(MESSAGE);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"PANEL_STATE"'), error);
  });

  it("stays silent when chrome.runtime is gone", async () => {
    vi.stubGlobal("chrome", {});
    await sendToBackground(MESSAGE);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("does not send when runtime.id is gone", async () => {
    runtime.id = undefined;
    await sendToBackground(MESSAGE);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("stays silent when the extension is lost while sending", async () => {
    runtime.sendMessage.mockImplementationOnce(async () => {
      runtime.id = undefined;
      throw new Error("Extension context invalidated.");
    });
    await sendToBackground(MESSAGE);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe("initBridge", () => {
  const options = () => ({
    store: { itemCount: signal(0), panelOpen: signal(true) } as unknown as Store,
    onTogglePanel: vi.fn(),
    onAddFromContext: vi.fn(),
  });

  it("listens and reports the state while the extension is alive", () => {
    initBridge(options());
    expect(runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
    expect(runtime.sendMessage).toHaveBeenCalledWith({ type: "PANEL_STATE", open: true });
  });

  it("does not throw when the extension was lost during start-up", () => {
    vi.stubGlobal("chrome", {});
    expect(() => initBridge(options())).not.toThrow();
  });
});
