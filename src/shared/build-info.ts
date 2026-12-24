// Which build is actually running (F-67). The values are baked in at build time (wxt.config.ts),
// not read from the manifest: after an extension update, a tab that has not been reloaded keeps
// running the old scripts, and this must show the old build in that case.
declare const __XAP_VERSION__: string;
declare const __XAP_BUILD_TIME__: string;

export interface BuildInfo {
  version: string;
  /** Local build time, "YYYY-MM-DD HH:mm". */
  builtAt: string;
  /** True for the development build that writes "[XAP]" logs. */
  diagnostic: boolean;
}

// `typeof` guards: the constants do not exist under Vitest.
export const BUILD_INFO: BuildInfo = {
  version: typeof __XAP_VERSION__ === "string" ? __XAP_VERSION__ : "0.0.0",
  builtAt: typeof __XAP_BUILD_TIME__ === "string" ? __XAP_BUILD_TIME__ : "-",
  diagnostic: import.meta.env.DEV === true,
};
