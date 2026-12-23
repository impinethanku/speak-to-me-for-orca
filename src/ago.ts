/** How long ago a reply came, in the panel's language: "2 min. ago", "2分钟前", "2분 전". */
const formats = new Map<string, Intl.RelativeTimeFormat>();

/**
 * `locale` is a BCP-47 tag, so a language added to the panel later needs nothing here.
 * Under 45 seconds is `justNow` (the panel's own text); 0 is "" (no time known).
 */
export function ago(locale: string, ms: number, justNow: string, now = Date.now()): string {
  if (!ms) return "";
  let rtf = formats.get(locale);
  if (!rtf) formats.set(locale, (rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" })));
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return justNow;
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}
