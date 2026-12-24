import preact from "@preact/preset-vite";
import { defineConfig } from "wxt";
import { version } from "./package.json";

// Shared file: edited by the PL only (see docs/agent_rule.md §1, docs/architecture.md §9).

/** Local time as "YYYY-MM-DD HH:mm". */
function buildStamp(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  return `${date} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

// Baked into the bundle for the "About" section (F-67, src/shared/build-info.ts). Computed once
// so that every script of one build carries the same stamp.
const buildTime = buildStamp(new Date());

export default defineConfig({
  srcDir: "src",
  outDir: ".output",
  // Explicit imports only (keeps Biome and readers honest about where symbols come from).
  imports: false,
  manifest: {
    name: "X Auto Playlist",
    description: "Play videos and images on x.com as a playlist.",
    permissions: ["storage", "contextMenus", "activeTab"],
    host_permissions: ["https://x.com/*"],
    action: {
      default_title: "X Auto Playlist",
      default_icon: {
        16: "icon/16.png",
        32: "icon/32.png",
        48: "icon/48.png",
      },
    },
  },
  vite: () => ({
    plugins: [preact()],
    define: {
      __XAP_VERSION__: JSON.stringify(version),
      __XAP_BUILD_TIME__: JSON.stringify(buildTime),
    },
  }),
});
