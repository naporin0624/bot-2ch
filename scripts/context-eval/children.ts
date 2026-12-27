/** The named variables of this process, for a child that should see no others. */
export const environmentOf = (names: readonly string[]): Readonly<Record<string, string | undefined>> => Object.fromEntries(names.map((name) => [name, process.env[name]]));

/** Runs `stop` when this process ends, also by Ctrl-C or a kill, which skip `exit` by themselves. Returns how to take it back. */
export const stopOnExit = (stop: () => void): (() => void) => {
  const exit = (): void => process.exit(130);
  process.once('exit', stop).once('SIGINT', exit).once('SIGTERM', exit);
  return () => {
    process.off('exit', stop).off('SIGINT', exit).off('SIGTERM', exit);
  };
};
