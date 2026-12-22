/**
 * What "Reset settings to defaults" leaves behind. Kept apart from the panel, with no imports, so a test can load it
 * without a page around it.
 */

type Kept = {
  rules: object;
  favourites: unknown;
  botVoices: unknown;
  mutedBots: unknown;
  mutedWords: unknown;
};

/** Favourites, bot voices and the "Don't read" lists survive a reset: they are collections, not settings to undo. */
export function resetSettings<S extends Kept>(defaults: S, defaultRules: S["rules"], current: S): S {
  return { ...defaults, rules: { ...defaultRules }, favourites: current.favourites, botVoices: current.botVoices, mutedBots: current.mutedBots, mutedWords: current.mutedWords };
}
