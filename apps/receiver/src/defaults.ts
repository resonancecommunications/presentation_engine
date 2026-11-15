/**
 * The online Resonance platform this app looks for when no platform announces
 * itself on the local network. Set at build time with
 * RESONANCE_DEFAULT_PLATFORM_URL (empty: local network and typed address only).
 */
export const DEFAULT_PLATFORM_URL: string = process.env.RESONANCE_DEFAULT_PLATFORM_URL ?? "";
