import type { Update } from "./update.ts";

/** The newer release to show at the top of the panel: none once that version's notice was closed. */
export const noticeFor = (update: unknown, closed: string | null): Update | null => {
  const u = update as Update | null;
  return u && typeof u.version === "string" && typeof u.url === "string" && u.version !== closed ? u : null;
};
