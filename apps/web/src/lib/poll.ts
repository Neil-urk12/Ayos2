/** How often the dashboard asks for changes. Each time reads every report, which Turso bills for. */
export const POLL_MS = 30_000;

export interface Polling {
	/** Stops for good, and drops the answer to a load that's under way. */
	stop(): void;
	/** Loads again now, and drops the answer to a load that's under way. Resolves when that's done. */
	refresh(): Promise<void>;
	/** Whether a load is under way. */
	loading(): boolean;
}

/**
 * Loads something now and every POLL_MS until it's stopped. It pauses while the tab is hidden, and
 * loads at once when the tab is shown again or the connection comes back.
 *
 * Only one load runs at a time, and only the latest one's answer is used, so an older answer can't
 * replace a newer one. An action that saves something and then shows it has to keep to that too: a
 * load that started before the save would put the old values back for up to POLL_MS. So it calls
 * refresh() if one is under way.
 */
export function poll<T>(
	load: (signal: AbortSignal) => Promise<T>,
	onData: (data: T) => void,
	onError: (error: unknown) => void
): Polling {
	let current: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;

	function drop() {
		clearTimeout(timer);
		current?.abort();
		current = undefined;
	}

	/** While the tab is hidden, a load that's under way may finish, but no new one starts. */
	async function run() {
		clearTimeout(timer);
		if (document.hidden) return;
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
		current = undefined;
		timer = setTimeout(run, POLL_MS);
	}

	document.addEventListener('visibilitychange', run);
	window.addEventListener('online', run);
	run();

	return {
		stop() {
			stopped = true;
			drop();
			document.removeEventListener('visibilitychange', run);
			window.removeEventListener('online', run);
		},
		async refresh() {
			drop();
			if (!stopped) await run();
		},
		loading: () => current !== undefined
	};
}
