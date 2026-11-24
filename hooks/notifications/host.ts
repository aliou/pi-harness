/**
 * Herdr and Rex own the desktop notification surface for terminals they
 * manage, so harness terminal effects only run elsewhere.
 */
export function isManagedTerminal(env: NodeJS.ProcessEnv): boolean {
  return env.HERDR_ENV === "1" || Boolean(env.REX_BLOCK);
}
