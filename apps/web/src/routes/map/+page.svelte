<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import IssueMap from '#lib/components/IssueMap.svelte';
	import { priorityTiers, queue, statusFilterOptions } from '#lib/state/queue.svelte.ts';

	const unpinned = $derived(queue.filteredItems.filter((i) => !i.location));

	function open(id: string) {
		queue.openIssue(id);
		goto(resolve('/'));
	}
</script>

<svelte:head>
	<title>Map view · AYOS Engineering</title>
</svelte:head>

<div class="page-head">
	<div>
		<h1>Map view</h1>
		<p class="subtitle">
			Issue groups by location. Pin size and number show the reports in a group; color shows its
			priority. Select a pin to open the issue.
		</p>
	</div>

	<div class="controls">
		<select bind:value={queue.selectedCategory} aria-label="Filter by category" class="select">
			<option value="ALL">All categories</option>
			{#each queue.categories as category (category)}
				<option value={category}>{category}</option>
			{/each}
		</select>

		<select bind:value={queue.selectedBarangay} aria-label="Filter by barangay" class="select">
			<option value="ALL">All barangays</option>
			{#each queue.barangays as barangay (barangay)}
				<option value={barangay}>{barangay}</option>
			{/each}
		</select>

		<select bind:value={queue.selectedStatus} aria-label="Filter by status" class="select">
			{#each statusFilterOptions as option (option.value)}
				<option value={option.value}>{option.label}</option>
			{/each}
		</select>
	</div>
</div>

<section class="map-card" aria-label="Issue map">
	<div class="map-box">
		<IssueMap items={queue.filteredItems} onSelect={open} />
	</div>
	<div class="legend">
		{#each priorityTiers as t (t.tier)}
			<span class="legend-item"><span class="dot" style="background: {t.color};"></span>{t.tier}</span>
		{/each}
		<span class="count">
			{queue.filteredItems.length - unpinned.length} of {queue.filteredItems.length} groups on the map
		</span>
	</div>
</section>

{#if unpinned.length > 0}
	<section class="panel" aria-label="Groups without GPS">
		<h2>Not on the map</h2>
		<p class="muted">These reports were filed before GPS was recorded.</p>
		<ul class="unpinned">
			{#each unpinned as item (item.id)}
				<li>
					<button type="button" class="link" onclick={() => open(item.id)}>{item.title}</button>
					<span class="muted">{item.category} · {item.street}, {item.barangay}</span>
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 20px;
	}

	h1 {
		margin: 0;
		font-size: 1.5rem;
		font-weight: 700;
		color: #0f172a;
	}

	.subtitle {
		margin: 4px 0 0;
		font-size: 0.85rem;
		color: #64748b;
		max-width: 640px;
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.select {
		height: 34px;
		padding: 0 12px;
		border-radius: 6px;
		border: 1px solid #cbd5e1;
		background: #ffffff;
		color: #1e293b;
		font-size: 0.8rem;
		font-weight: 500;
		cursor: pointer;
	}

	.map-card,
	.panel {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 14px;
		margin-bottom: 16px;
	}

	.map-box {
		height: calc(100vh - 260px);
		min-height: 420px;
	}

	.legend {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 14px;
		margin-top: 10px;
		font-size: 0.76rem;
		color: #334155;
	}

	.legend-item {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.dot {
		width: 9px;
		height: 9px;
		border-radius: 999px;
	}

	.count {
		margin-left: auto;
		color: #64748b;
	}

	h2 {
		margin: 0 0 4px;
		font-size: 0.9rem;
		font-weight: 700;
		color: #0f172a;
	}

	.muted {
		font-size: 0.75rem;
		color: #64748b;
	}

	p.muted {
		margin: 0 0 10px;
	}

	.unpinned {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.unpinned li {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.link {
		background: transparent;
		border: none;
		padding: 0;
		text-align: left;
		font-size: 0.84rem;
		font-weight: 600;
		color: #0f172a;
		cursor: pointer;
	}

	.link:hover {
		color: #2563eb;
		text-decoration: underline;
	}
</style>
