<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import IssueDetailView from '#lib/components/IssueDetailView.svelte';
	import IssueMap from '#lib/components/IssueMap.svelte';
	import { duplicates } from '#lib/state/duplicates.svelte.ts';
	import {
		priorityTiers,
		queue,
		scoreColor,
		statusFilterOptions
	} from '#lib/state/queue.svelte.ts';

	const unpinned = $derived(queue.filteredItems.filter((i) => !i.location).length);

	/** Descriptions can run long; the row shows the start, the tooltip the rest. */
	function shorten(text: string, max = 90): string {
		const flat = text.replace(/\s+/g, ' ');
		return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
	}

	function statusClass(status: string): string {
		if (status === 'In progress') return 'pill progress';
		if (status === 'Verified') return 'pill verified';
		if (status === 'Resolved') return 'pill resolved';
		if (status === 'Removed') return 'pill removed';
		return 'pill received';
	}
</script>
{#if queue.selectedIssue}
	<IssueDetailView issue={queue.selectedIssue} />
{:else}
	<div class="page-head">
	<div>
		<h1>Priority queue</h1>
		<p class="subtitle">
			Issue groups ranked by priority score. Scores support decisions; they don't set repair schedules.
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

		<button type="button" class="btn-export" onclick={() => queue.exportCsv()}>
			Export CSV
		</button>
	</div>
</div>

<section class="kpi-grid" aria-label="Key metrics">
	<div class="kpi-card">
		<div class="kpi-label">
			{queue.selectedStatus === 'OPEN' ? 'Open issue groups' : 'Issue groups shown'}
		</div>
		<div class="kpi-value">{queue.filteredItems.length}</div>
		<div class="kpi-note">From {queue.reportTotal} {queue.reportTotal === 1 ? 'report' : 'reports'}</div>
	</div>

	<div class="kpi-card">
		<div class="kpi-label">Awaiting duplicate check</div>
		<div class="kpi-value">{duplicates.totalCount}</div>
		<div class="kpi-note">{duplicates.oldestWaitingLabel ?? 'Nothing waiting'}</div>
	</div>

	<div class="kpi-card">
		<div class="kpi-label">Critical priority</div>
		<div class="kpi-value">{queue.criticalCount}</div>
		<div class="kpi-note">Score 80 and above</div>
	</div>

	<div class="kpi-card">
		<div class="kpi-label">Median time to verify</div>
		<div class="kpi-value">
			{queue.medianVerifyHours === null ? '—' : `${queue.medianVerifyHours.toFixed(1)} h`}
		</div>
		<div class="kpi-note">Last 30 days</div>
	</div>
</section>


	<div class="queue-grid">
	<section class="table-card" aria-label="Ranked issue groups">
		<table class="queue-table">
			<thead>
				<tr>
					<th class="col-rank">#</th>
					<th>ISSUE GROUP</th>
					<th class="col-num">REPORTS</th>
					<th class="col-age">AGE</th>
					<th class="col-score">SCORE</th>
					<th class="col-status">STATUS</th>
				</tr>
			</thead>
			<tbody>
				{#each queue.filteredItems as item, index (item.id)}
					<tr class="clickable-row" onclick={() => queue.openIssue(item.id)}>
						<td class="col-rank muted">{index + 1}</td>
						<td>
							<div class="issue-title" title={item.title.length > 90 ? item.title : undefined}>
								{shorten(item.title)}
								{#if item.unreviewedFixed > 0}
									<span class="fixed-tag" title="{item.unreviewedFixed} new “Looks fixed” from residents">
										Looks fixed · {item.unreviewedFixed}
									</span>
								{/if}
								{#if item.manualChecks.length > 0}
									<span class="manual-tag" title={item.manualChecks.map((m) => `${m.id}: ${m.reason}`).join(', ')}>
										Needs manual check
									</span>
								{/if}
							</div>
							<div class="issue-meta">{item.category} · {item.street}, {item.barangay}</div>
						</td>
						<td class="col-num">{item.reports}</td>
						<td class="col-age muted">{item.ageDays} {item.ageDays === 1 ? 'day' : 'days'}</td>
						<td class="col-score">
							<div class="score-wrap">
								<span class="score-num">{item.score}</span>
								<div class="bar-track">
									<div
										class="bar-fill"
										style="width: {item.score}%; background: {scoreColor(item.score)};"
									></div>
								</div>
							</div>
						</td>
						<td class="col-status">
							<span class={statusClass(item.status)}>{item.status}</span>
						</td>
					</tr>
				{:else}
					<tr>
						<td colspan="6" class="empty-row">No issue groups match these filters.</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>

	<aside class="cluster-card" aria-label="Where issues cluster">
		<div class="cluster-head">
			<h2>Where issues cluster</h2>
			<a href={resolve('/map')} class="text-link">Open map</a>
		</div>
		<div class="cluster-map">
			<IssueMap items={queue.filteredItems} interactive={false} onSelect={(id) => queue.openIssue(id)} />
		</div>
		<div class="legend">
			{#each priorityTiers as t (t.tier)}
				<span class="legend-item"><span class="dot" style="background: {t.color};"></span>{t.tier}</span>
			{/each}
		</div>
		{#if unpinned > 0}
			<p class="cluster-note">
				{unpinned}
				{unpinned === 1 ? "group has no GPS and isn't" : "groups have no GPS and aren't"} on the map.
			</p>
		{/if}
		<div class="dup-row">
			<span>
				{#if duplicates.totalCount > 0}
					{duplicates.totalCount} new {duplicates.totalCount === 1 ? 'report has' : 'reports have'} a possible match
				{:else}
					No reports waiting for a duplicate check
				{/if}
			</span>
			{#if duplicates.totalCount > 0}
				<button type="button" class="btn-review" onclick={() => goto(resolve('/duplicates'))}>
					Review
				</button>
			{/if}
		</div>
	</aside>
	</div>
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
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.select,
	.btn-export {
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

	.btn-export:hover {
		background: #f1f5f9;
	}

	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 14px;
		margin-bottom: 18px;
	}

	.kpi-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 16px 18px;
	}

	.kpi-label {
		font-size: 0.78rem;
		color: #64748b;
	}

	.kpi-value {
		font-size: 1.65rem;
		font-weight: 700;
		color: #0f172a;
		margin: 6px 0 4px;
	}

	.kpi-note {
		font-size: 0.72rem;
		color: #94a3b8;
	}

	.queue-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 320px;
		gap: 18px;
		align-items: start;
	}

	@media (max-width: 1100px) {
		.queue-grid {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.cluster-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 16px 18px;
	}

	.cluster-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	.cluster-head h2 {
		margin: 0;
		font-size: 0.9rem;
		font-weight: 700;
		color: #0f172a;
	}

	.text-link {
		font-size: 0.78rem;
		font-weight: 500;
		color: #2563eb;
	}

	.cluster-map {
		height: 280px;
	}

	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-top: 10px;
		font-size: 0.74rem;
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

	.cluster-note {
		margin: 8px 0 0;
		font-size: 0.72rem;
		color: #94a3b8;
	}

	.dup-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-top: 12px;
		padding-top: 12px;
		border-top: 1px solid #f1f5f9;
		font-size: 0.78rem;
		color: #334155;
	}

	.btn-review {
		flex-shrink: 0;
		height: 32px;
		padding: 0 14px;
		border: none;
		border-radius: 6px;
		background: #1d4ed8;
		color: #ffffff;
		font-size: 0.78rem;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-review:hover {
		background: #1e40af;
	}

	.table-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		overflow-x: auto;
	}

	.queue-table {
		width: 100%;
		border-collapse: collapse;
		text-align: left;
	}

	.queue-table th {
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		color: #64748b;
		padding: 12px 16px;
		border-bottom: 1px solid #e2e8f0;
	}

	.queue-table td {
		padding: 13px 16px;
		border-bottom: 1px solid #f1f5f9;
		vertical-align: middle;
	}

	.queue-table tbody tr:last-child td {
		border-bottom: none;
	}

	.queue-table tbody tr:hover {
		background: #f8fafc;
	}

	.col-rank {
		width: 44px;
	}

	.col-num {
		width: 90px;
		font-size: 0.82rem;
	}

	.col-age {
		width: 100px;
		font-size: 0.82rem;
	}

	.col-score {
		width: 150px;
	}

	.col-status {
		width: 120px;
	}

	.muted {
		color: #64748b;
		font-size: 0.82rem;
	}

	.issue-title {
		font-size: 0.86rem;
		font-weight: 600;
		color: #0f172a;
	}

	.fixed-tag {
		display: inline-block;
		margin-left: 6px;
		padding: 1px 7px;
		border-radius: 999px;
		background: #d1fae5;
		color: #065f46;
		font-size: 0.68rem;
		font-weight: 700;
		vertical-align: middle;
	}

	.manual-tag {
		display: inline-block;
		margin-left: 6px;
		padding: 1px 7px;
		border-radius: 999px;
		background: #fef3c7;
		color: #92400e;
		font-size: 0.68rem;
		font-weight: 700;
		vertical-align: middle;
	}

	.issue-meta {
		font-size: 0.75rem;
		color: #64748b;
		margin-top: 2px;
	}

	.score-wrap {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.score-num {
		font-size: 0.82rem;
		font-weight: 700;
		min-width: 24px;
		color: #0f172a;
	}

	.bar-track {
		flex: 1;
		height: 6px;
		background: #e2e8f0;
		border-radius: 999px;
		overflow: hidden;
	}

	.bar-fill {
		height: 100%;
		border-radius: 999px;
	}

	.pill {
		display: inline-block;
		padding: 3px 9px;
		border-radius: 999px;
		font-size: 0.72rem;
		font-weight: 600;
	}

	.pill.progress {
		background: #fef3c7;
		color: #b45309;
	}

	.pill.verified {
		background: #dbeafe;
		color: #1d4ed8;
	}

	.empty-row {
		padding: 28px 16px;
		text-align: center;
		color: #94a3b8;
		font-size: 0.82rem;
	}

	.pill.resolved {
		background: #dcfce7;
		color: #166534;
	}

	.pill.removed {
		background: #fee2e2;
		color: #991b1b;
	}

	.pill.received {
		background: #f1f5f9;
		color: #475569;
	}
</style>