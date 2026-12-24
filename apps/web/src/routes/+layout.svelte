<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Sidebar from '#lib/components/Sidebar.svelte';
	import { staff } from '#lib/state/auth.svelte.ts';
	import { reports } from '#lib/state/reports.svelte.ts';
	import { settings } from '#lib/state/settings.svelte.ts';
	import '../app.css';

	let { children } = $props();

	staff.init();

	const onLogin = $derived(page.url.pathname === '/login');

	// Signed-out staff go to /login; signed-in staff skip it.
	$effect(() => {
		if (!staff.ready) return;
		if (!staff.signedIn && !onLogin) goto(resolve('/login'));
		else if (staff.signedIn && onLogin) goto(resolve('/'));
	});

	// Keep the reports, the settings and who is signed in up to date while signed in.
	$effect(() => {
		if (!staff.signedIn) return;
		return untrack(() => {
			const stopAccount = staff.watch();
			const stopReports = reports.start();
			const stopSettings = settings.start();
			return () => {
				stopAccount();
				stopReports();
				stopSettings();
				reports.stop();
			};
		});
	});

	// Before that the pages would say that there's nothing to do, or show scores that then change.
	const loaded = $derived(reports.loaded && (settings.loaded || settings.error !== null));
</script>

{#if onLogin}
	{@render children()}
{:else if staff.signedIn}
	<div class="shell">
		<Sidebar />
		<main class="workspace">
			{#if reports.error}
				<div class="load-error" role="alert">{reports.error}</div>
			{/if}
			{#if settings.error}
				<div class="load-error" role="alert">{settings.error}</div>
			{/if}
			{#if loaded}
				{@render children()}
			{:else if !reports.error}
				<p class="loading" role="status">Loading reports…</p>
			{/if}
		</main>
	</div>
{:else if staff.waiting}
	<p class="loading waiting" role="alert">{staff.waiting}</p>
{:else if !staff.ready}
	<p class="loading waiting" role="status">Loading…</p>
{/if}

<style>
	.shell {
		display: flex;
		width: 100vw;
		height: 100vh;
		overflow: hidden;
		background: #f8fafc;
		color: #0f172a;
	}

	.workspace {
		flex: 1;
		min-width: 0;
		overflow-y: auto;
		padding: 28px 32px;
	}

	.load-error {
		margin-bottom: 14px;
		padding: 10px 14px;
		border-radius: 8px;
		border: 1px solid #fecaca;
		background: #fef2f2;
		color: #b91c1c;
		font-size: 0.82rem;
	}

	.loading {
		color: #64748b;
		font-size: 0.85rem;
	}

	.waiting {
		padding: 28px 32px;
	}
</style>
