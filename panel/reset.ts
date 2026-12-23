/**
 * What "Reset settings to defaults" leaves behind. Kept apart from the panel, with no imports, so a test can load it
 * without a page around it.
 */

type Kept = {
  rules: { skipLines?: string[] };
  favourites: unknown;
  botVoices: unknown;
  mutedBots: unknown;
  mutedWords: unknown;
  apiTts: unknown;
  gptsovits?: unknown;
};

/**
 * Favourites, bot voices and the "Don't read" lists survive a reset: they are collections, not settings to undo.
 * So do the TTS server's settings and the lines to skip, which take typing to get back. The voice in use goes back
 * to the default like every other setting, also when it was the server's.
 */
export function resetSettings<S extends Kept>(defaults: S, defaultRules: S["rules"], current: S): S {
  const { skipLines } = current.rules;
  return {
    ...defaults,
    rules: { ...defaultRules, ...(skipLines ? { skipLines } : {}) },
    favourites: current.favourites,
    botVoices: current.botVoices,
    mutedBots: current.mutedBots,
    mutedWords: current.mutedWords,
    apiTts: current.apiTts,
    ...(current.gptsovits !== undefined ? { gptsovits: current.gptsovits } : {}),
  };
}
