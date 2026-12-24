/** How often the dashboard asks for changes. Each time reads every report, which Turso bills for. */
export const POLL_MS = 30_000;

/**
 * Loads something now and every POLL_MS until the returned function is called. It pauses while the
 * tab is hidden, and loads at once when the tab is shown again or the connection comes back.
 *
 * Only one load runs at a time, and only the latest one's answer is used, so an older answer can't
 * replace a newer one. An action that saves something and then shows it has to keep to that too: a
 * load that started before the save would put the old values back for up to POLL_MS.
 */
export function poll<T>(
	load: (signal: AbortSignal) => Promise<T>,
	onData: (data: T) => void,
	onError: (error: unknown) => void
): () => void {
	let current: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function refresh() {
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
		timer = setTimeout(refresh, POLL_MS);
	}

	document.addEventListener('visibilitychange', refresh);
	window.addEventListener('online', refresh);
	refresh();

	return () => {
		clearTimeout(timer);
		current?.abort();
		document.removeEventListener('visibilitychange', refresh);
		window.removeEventListener('online', refresh);
	};
}
