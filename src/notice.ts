import type { Update } from "./update.ts";

/** The newer release to show at the top of the panel: none once that version's notice was closed. */
export const noticeFor = (update: unknown, closed: string | null): Update | null => {
  const u = update as Update | null;
  return u && typeof u.version === "string" && typeof u.url === "string" && u.version !== closed ? u : null;
};

/** Writes only what changed: the area is a live region, read out again each time it is written. */
export function showNotice(box: { hidden: boolean }, name: { textContent: string | null }, text: string | null) {
  if (text !== null && name.textContent !== text) name.textContent = text;
  if (box.hidden !== (text === null)) box.hidden = text === null;
}
