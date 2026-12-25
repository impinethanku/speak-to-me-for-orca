import type { Update } from "./update.ts";

/** What the pulse brought, when it is a release that can be shown. */
export const noticeFor = (update: unknown): Update | null => {
  const u = update as Update | null;
  return u && typeof u.version === "string" && typeof u.url === "string" ? u : null;
};
