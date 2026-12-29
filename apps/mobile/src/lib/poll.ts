import { AppState } from 'react-native';

/** How often the app asks for changes. Each time reads every open report, which Turso bills for. */
export const POLL_MS = 30_000;

export type Polling = {
  /** Stops for good, and drops the answer to a load that's under way. */
  stop: () => void;
  /** Loads again now, and drops the answer to a load that's under way. Resolves when that's done. */
  refresh: () => Promise<void>;
};

/**
 * Loads something now and every POLL_MS until it's stopped. It pauses while the app is in the
 * background, and loads at once when the app comes back to the front. The dashboard does the same:
 * apps/web/src/lib/poll.ts.
 *
 * Only one load runs at a time, and only the latest one's answer is used, so an older answer can't
 * replace a newer one. After saving a change, call refresh(): a load that started before the change
 * would put the old values back.
 */
export function poll<T>(
  load: (signal: AbortSignal) => Promise<T>,
  onData: (data: T) => void,
  onError: (error: unknown) => void,
): Polling {
  let current: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function drop() {
    clearTimeout(timer);
    current?.abort();
    current = undefined;
  }

  /** In the background, a load that's under way may finish, but no new one starts. */
  async function run() {
    clearTimeout(timer);
    if (AppState.currentState === 'background') return;
    current?.abort();
    const { signal } = (current = new AbortController());
    try {
      const data = await load(signal);
      if (signal.aborted) return;
      onData(data);
    } catch (error) {
      if (signal.aborted) return;
      onError(error);
    }
    // Showing the answer can stop or refresh this.
    if (signal.aborted) return;
    current = undefined;
    timer = setTimeout(run, POLL_MS);
  }

  const subscription = AppState.addEventListener('change', (next) => {
    if (next === 'active') run();
  });
  run();

  return {
    stop() {
      stopped = true;
      drop();
      subscription.remove();
    },
    async refresh() {
      drop();
      if (!stopped) await run();
    },
  };
}
