import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    await delay();
  }
};

/**
 * Menu items change when a call is made (Chrome handles the calls in order); the reply of
 * removeAll / update arrives later.
 */
function fakeChrome() {
  const items = new Map<string, string>();
  const errors: string[] = [];
  const stored: { settings: { language: string } } = { settings: { language: "en" } };
  const runtime = {
    lastError: undefined as { message: string } | undefined,
    onInstalled: fakeEvent(),
    onStartup: fakeEvent(),
    onMessage: fakeEvent(),
  };
  const contextMenus = {
    onClicked: fakeEvent(),
    removeAll: vi.fn(async () => {
      items.clear();
      await delay();
    }),
    create: vi.fn((props: { id: string; title: string }, callback?: () => void) => {
      let message: string | undefined;
      if (items.has(props.id)) {
        message = `Cannot create item with duplicate id ${props.id}`;
        errors.push(message);
      } else {
        items.set(props.id, props.title);
      }
      void delay().then(() => {
        runtime.lastError = message === undefined ? undefined : { message };
        callback?.();
        runtime.lastError = undefined;
      });
    }),
    update: vi.fn(async (id: string, props: { title: string }) => {
      if (!items.has(id)) {
        throw new Error(`Cannot find menu item with id ${id}`);
      }
      items.set(id, props.title);
    }),
  };
  const storageChanged = fakeEvent();
  const chrome = {
    runtime,
    contextMenus,
    action: { onClicked: fakeEvent() },
    storage: {
      local: { get: vi.fn(async () => structuredClone(stored)) },
      session: { setAccessLevel: vi.fn(async () => undefined) },
      onChanged: storageChanged,
    },
  };
  const setLanguage = (language: string) => {
    stored.settings = { language };
    storageChanged.fire({ settings: { newValue: { language } } }, "local");
  };
  return { chrome, items, errors, runtime, contextMenus, setLanguage };
}

let fake: ReturnType<typeof fakeChrome>;

async function start(): Promise<void> {
  const { setupBackground } = await import("@/lib/background");
  setupBackground();
}

async function titlesFor(language: "ja" | "en"): Promise<Record<string, string>> {
  const { translate } = await import("@/lib/i18n/core");
  return {
    [CONTEXT_MENU_IDS.addToEnd]: translate(language, "contextMenu.addToEnd"),
    [CONTEXT_MENU_IDS.addNext]: translate(language, "contextMenu.addNext"),
  };
}

beforeEach(() => {
  vi.resetModules();
  fake = fakeChrome();
  vi.stubGlobal("chrome", fake.chrome);
  vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("context menu setup", () => {
  it("does not create duplicate ids when onInstalled and onStartup both fire", async () => {
    await start();
    fake.runtime.onInstalled.fire();
    fake.runtime.onStartup.fire();
    await settle();
    expect(fake.errors).toEqual([]);
    expect(Object.fromEntries(fake.items)).toEqual(await titlesFor("en"));
  });

  it("runs the next setup after a failed one", async () => {
    await start();
    fake.contextMenus.removeAll.mockRejectedValueOnce(new Error("boom"));
    fake.runtime.onInstalled.fire();
    fake.runtime.onStartup.fire();
    await settle();
    expect(Object.fromEntries(fake.items)).toEqual(await titlesFor("en"));
  });

  it("reads lastError in the create callback", async () => {
    await start();
    fake.contextMenus.removeAll.mockImplementationOnce(async () => undefined);
    fake.items.set(CONTEXT_MENU_IDS.addToEnd, "stale");
    fake.runtime.onInstalled.fire();
    await settle();
    expect(console.debug).toHaveBeenCalledWith(
      expect.stringContaining("contextMenus.create failed"),
      CONTEXT_MENU_IDS.addToEnd,
      expect.stringContaining("duplicate id"),
    );
  });

  // The change lands at different points of the running setup.
  it.each([0, 1, 2, 3])("ends with the new titles (language change after %i ticks)", async (n) => {
    await start();
    fake.runtime.onInstalled.fire();
    for (let i = 0; i < n; i += 1) {
      await Promise.resolve();
    }
    fake.setLanguage("ja");
    await settle();
    expect(Object.fromEntries(fake.items)).toEqual(await titlesFor("ja"));
  });
});
