import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupBackground } from "@/lib/background";
import { CONTEXT_MENU_IDS } from "@/shared/messages";

type Listener = (...args: unknown[]) => void;

function fakeEvent() {
  const listeners: Listener[] = [];
  return {
    addListener: (listener: Listener) => listeners.push(listener),
    fire: (...args: unknown[]) => {
      for (const listener of listeners) {
        listener(...args);
      }
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

const NO_RECEIVER = "Could not establish connection. Receiving end does not exist.";
const TAB = { id: 7, url: "https://x.com/i/history/likes", status: "complete" };

function fakeChrome() {
  const stored: Record<string, unknown> = {};
  const calls: string[] = [];
  const chrome = {
    runtime: { onInstalled: fakeEvent(), onStartup: fakeEvent(), onMessage: fakeEvent() },
    contextMenus: { onClicked: fakeEvent() },
    action: { onClicked: fakeEvent() },
    tabs: {
      sendMessage: vi.fn(async (_tabId: number, _message: unknown): Promise<unknown> => {
        throw new Error(NO_RECEIVER);
      }),
      reload: vi.fn(async (_tabId: number) => {
        calls.push("reload");
      }),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => structuredClone({ [key]: stored[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(stored, items);
          calls.push("set");
        }),
      },
      onChanged: fakeEvent(),
    },
  };
  return { chrome, stored, calls };
}

let fake: ReturnType<typeof fakeChrome>;

beforeEach(() => {
  fake = fakeChrome();
  vi.stubGlobal("chrome", fake.chrome);
  vi.spyOn(console, "debug").mockImplementation(() => undefined);
  setupBackground();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function clickIcon(tab: object = TAB): Promise<void> {
  fake.chrome.action.onClicked.fire(tab);
  await settle();
}

describe("toolbar click on a tab without a receiver", () => {
  it("opens the panel through uiPrefs, then reloads the tab once", async () => {
    fake.stored.uiPrefs = { panelWidth: 420, panelOpen: false, playerWindow: null };
    await clickIcon();
    expect(fake.stored.uiPrefs).toEqual({ panelWidth: 420, panelOpen: true, playerWindow: null });
    expect(fake.chrome.tabs.reload).toHaveBeenCalledWith(TAB.id);
    expect(fake.calls).toEqual(["set", "reload"]);
  });

  it("works when no uiPrefs were saved yet", async () => {
    await clickIcon();
    expect(fake.stored.uiPrefs).toEqual({ panelOpen: true });
    expect(fake.chrome.tabs.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads even when uiPrefs cannot be written", async () => {
    fake.chrome.storage.local.set.mockRejectedValueOnce(new Error("quota"));
    await clickIcon();
    expect(fake.chrome.tabs.reload).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite uiPrefs when they cannot be read, but still reloads", async () => {
    fake.chrome.storage.local.get.mockRejectedValueOnce(new Error("boom"));
    await clickIcon();
    expect(fake.chrome.storage.local.set).not.toHaveBeenCalled();
    expect(fake.chrome.tabs.reload).toHaveBeenCalledTimes(1);
  });
});

describe("no reload", () => {
  const expectUntouched = () => {
    expect(fake.chrome.tabs.sendMessage).toHaveBeenCalledTimes(1);
    expect(fake.chrome.tabs.reload).not.toHaveBeenCalled();
    expect(fake.chrome.storage.local.set).not.toHaveBeenCalled();
  };

  it("when the message was delivered", async () => {
    fake.chrome.tabs.sendMessage.mockResolvedValueOnce({ ok: true });
    await clickIcon();
    expectUntouched();
  });

  it.each([
    ["another site", { ...TAB, url: "https://example.com/" }],
    ["a look-alike host", { ...TAB, url: "https://x.com.example.com/" }],
    ["a tab without a visible url", { ...TAB, url: undefined }],
    ["a tab that is still loading", { ...TAB, status: "loading" }],
  ])("on %s", async (_name, tab) => {
    await clickIcon(tab);
    expectUntouched();
  });

  it("on another error", async () => {
    fake.chrome.tabs.sendMessage.mockRejectedValueOnce(
      new Error("The message port closed before a response was received."),
    );
    await clickIcon();
    expectUntouched();
  });

  it.each(Object.values(CONTEXT_MENU_IDS))("from the context menu (%s)", async (menuItemId) => {
    fake.chrome.contextMenus.onClicked.fire({ menuItemId }, TAB);
    await settle();
    expectUntouched();
  });
});
