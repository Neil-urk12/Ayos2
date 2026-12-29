import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { poll, POLL_MS, type Polling } from './poll';

const app = vi.hoisted(() => ({
  currentState: 'active',
  listeners: new Set<(state: string) => void>(),
  addEventListener(_: 'change', listener: (state: string) => void) {
    app.listeners.add(listener);
    return { remove: () => app.listeners.delete(listener) };
  },
}));
vi.mock('react-native', () => ({ AppState: app }));
function goTo(state: 'active' | 'inactive' | 'background') {
  app.currentState = state;
  for (const listener of app.listeners) listener(state);
}

/** The loads so far, for tests to answer. */
let loads: (PromiseWithResolvers<string> & { signal: AbortSignal })[];
let shown: string[];
let errors: unknown[];
let polling: Polling;
let onShown: () => void;

function start() {
  polling = poll(
    (signal) => {
      const load = { ...Promise.withResolvers<string>(), signal };
      loads.push(load);
      return load.promise;
    },
    (data) => {
      shown.push(data);
      onShown();
    },
    (error) => errors.push(error),
  );
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  app.currentState = 'active';
  [loads, shown, errors] = [[], [], []];
  onShown = () => {};
  start();
});
afterEach(() => {
  polling.stop();
  vi.useRealTimers();
});

describe('poll', () => {
  it('loads at once, then again a while after each answer', async () => {
    expect(loads).toHaveLength(1);
    loads[0].resolve('a');
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(loads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(loads).toHaveLength(2);
    loads[1].resolve('b');
    await settle();
    expect(shown).toEqual(['a', 'b']);
  });

  it('never starts a load while one is under way', async () => {
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(loads).toHaveLength(1);
  });

  it('goes on after a failure', async () => {
    loads[0].reject(new Error('down'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(errors).toHaveLength(1);
    loads[1].resolve('b');
    await settle();
    expect(shown).toEqual(['b']);
  });

  it('pauses in the background, and loads when the app is back in front', async () => {
    loads[0].resolve('a');
    await settle();
    goTo('background');
    await polling.refresh();
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(loads).toHaveLength(1);
    goTo('active');
    expect(loads).toHaveLength(2);
  });

  it('starts over when the app comes to the front during a load', async () => {
    goTo('background');
    goTo('active');
    expect(loads).toHaveLength(2);
    expect(loads[0].signal.aborted).toBe(true);
    loads[1].resolve('new');
    loads[0].resolve('old');
    await settle();
    expect(shown).toEqual(['new']);
  });

  it('goes on while iOS has something over the app', async () => {
    goTo('inactive');
    loads[0].resolve('a');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(loads).toHaveLength(2);
  });

  it('uses an answer that comes in while in the background, but doesn’t go on', async () => {
    goTo('background');
    loads[0].resolve('a');
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(shown).toEqual(['a']);
    expect(loads).toHaveLength(1);
  });

  it('drops an older load when it’s refreshed, and has one timer after that', async () => {
    polling.refresh();
    expect(loads[0].signal.aborted).toBe(true);
    loads[1].resolve('new');
    await settle();
    loads[0].resolve('old');
    await settle();
    expect(shown).toEqual(['new']);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(loads).toHaveLength(3);
  });

  it('says nothing about the failure of a load it dropped', async () => {
    polling.refresh();
    loads[0].reject(new Error('aborted'));
    await settle();
    expect(errors).toEqual([]);
  });

  it('can be stopped by the answer it shows', async () => {
    onShown = () => polling.stop();
    loads[0].resolve('gone');
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(loads).toHaveLength(1);
  });

  it('drops everything when it’s stopped', async () => {
    polling.stop();
    expect(loads[0].signal.aborted).toBe(true);
    loads[0].resolve('late');
    goTo('active');
    await polling.refresh();
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(shown).toEqual([]);
    expect(loads).toHaveLength(1);
    expect(app.listeners.size).toBe(0);
  });
});
