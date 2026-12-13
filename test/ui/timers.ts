// The page's own timers, held: a timeout or an interval of one of the given delays is kept instead of started, and a
// test runs it when it says. Others (Preact's, Testing Library's) run as they would.
export interface Held {
  ms: number;
  fn: () => void;
  cleared: boolean;
}

export function holdTimers({ timeouts = [], intervals = [] }: { timeouts?: readonly number[]; intervals?: readonly number[] }): { held: Held[]; pending: (ms?: number) => Held[]; fire: (ms: number) => void; restore: () => void } {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  const held: Held[] = [];
  const hold = (start: typeof setTimeout, delays: readonly number[]) =>
    ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== undefined && delays.includes(ms)) {
        const h: Held = { ms, fn, cleared: false };
        held.push(h);
        return h;
      }
      return start(fn, ms, ...rest);
    }) as typeof setTimeout;
  const clear = (stop: typeof clearTimeout) =>
    ((id: unknown) => {
      if (held.includes(id as Held)) (id as Held).cleared = true;
      else stop(id as Parameters<typeof clearTimeout>[0]);
    }) as typeof clearTimeout;
  globalThis.setTimeout = hold(real.setTimeout, timeouts);
  globalThis.setInterval = hold(real.setInterval as unknown as typeof setTimeout, intervals) as unknown as typeof setInterval;
  globalThis.clearTimeout = clear(real.clearTimeout);
  globalThis.clearInterval = clear(real.clearInterval as unknown as typeof clearTimeout) as unknown as typeof clearInterval;
  const pending = (ms?: number): Held[] => held.filter((h) => !h.cleared && (ms === undefined || h.ms === ms));
  return {
    held,
    pending,
    /** Runs the latest live timer of that delay, as its time would have come. */
    fire: (ms) => {
      const h = pending(ms).at(-1);
      if (!h) throw new Error(`no ${ms} ms timer is waiting`);
      h.fn();
    },
    restore: () => Object.assign(globalThis, real),
  };
}
