<script lang="ts">
	import { tick } from 'svelte';
	import type { IssueGroup, IssueStatus } from '#lib/state/queue.svelte.ts';
	import { everyReporter, queue } from '#lib/state/queue.svelte.ts';
	import RemoveIssueForm from '#lib/components/RemoveIssueForm.svelte';
	import { photos } from '#lib/state/photos.svelte.ts';
	import { settings } from '#lib/state/settings.svelte.ts';

	let { issue }: { issue: IssueGroup } = $props();

	const weights = $derived(settings.current.weights);

	// Derived, so the effect only reruns for another issue, not every time the reports change.
	const issueId = $derived(issue.id);
	$effect(() => photos.watch([issueId]));
	const loadedPhotos = $derived(photos.of(issueId));
	// Photos load on their own, and can still have those of a report that was just unmerged.
	const reportIds = $derived(issue.reportItems.map((r) => r.id));
	const groupPhotos = $derived(
		loadedPhotos?.photos?.filter((photo) => reportIds.includes(photo.reportId)) ?? null
	);

	/** The change to this issue that's being saved. Until it is, the others have to wait. */
	const saving = $derived(queue.saving[issueId]);

	/** Saves what was picked in a select, then makes it show what's true, as saving can fail. */
	async function pick(select: HTMLSelectElement, save: () => Promise<void>, current: () => string) {
		await save();
		await tick();
		// They left the issue.
		if (!select.isConnected) return;
		select.value = current();
		// Being disabled took the focus away.
		if (document.activeElement === document.body) select.focus({ preventScroll: true });
	}
</script>

<div class="detail-topbar">
	<button type="button" class="back-link" onclick={() => queue.closeIssue()}>
		← Priority queue
	</button>

	<div class="top-actions">
		{#if saving}
			<span class="saving" role="status">Saving…</span>
		{/if}
		<select
			value={issue.status}
			onchange={({ currentTarget: select }) =>
				// Removed isn't saved yet: it needs a reason first (below).
				pick(
					select,
					() => queue.setStatus(issue.id, select.value as IssueStatus),
					() => issue.status
				)}
			disabled={Boolean(saving)}
			aria-label="Issue status"
			class="status-select"
		>
			<option value="In progress">In progress</option>
			<option value="Verified">Verified</option>
			<option value="Received">Received</option>
			<option value="Resolved">Resolved</option>
			<option value="Removed">Removed</option>
		</select>
		{#if issue.status === 'Removed'}
			<button
				type="button"
				class="btn-outline"
				disabled={Boolean(saving)}
				onclick={() => queue.restoreIssue(issue.id)}
			>
				{saving?.action === 'restore' ? 'Restoring…' : 'Restore'}
			</button>
		{:else}
			<button
				type="button"
				class="btn-outline btn-danger"
				disabled={Boolean(saving)}
				onclick={() => (queue.removingIssueId = issue.id)}
			>
				Remove report
			</button>
		{/if}
	</div>
</div>

{#if issue.unreviewedFixed > 0}
	<div class="fixed-banner" role="alert">
		<div>
			<strong>Residents say it looks fixed.</strong>
			{issue.unreviewedFixed}
			{issue.unreviewedFixed === 1 ? 'resident' : 'residents'} answered “Looks fixed” since this was
			last reviewed ({issue.confirmFixed} fixed · {issue.confirmStillThere} still there in total). Check the
			site, then resolve it or keep it open.
		</div>
		<div class="banner-actions">
			<button
				type="button"
				class="btn-outline"
				disabled={Boolean(saving)}
				onclick={() => queue.setStatus(issue.id, 'Resolved')}
			>
				Mark resolved
			</button>
			<button
				type="button"
				class="btn-outline"
				disabled={Boolean(saving)}
				onclick={() => queue.dismissLooksFixed(issue.id)}
			>
				{saving?.action === 'keep-open' ? 'Saving…' : 'Still broken, keep open'}
			</button>
		</div>
	</div>
{/if}

{#if issue.manualChecks.length > 0}
	<div class="manual-banner" role="alert">
		<div>
			<strong>Needs manual check.</strong>
			Photo analysis didn't finish, so duplicate matching for
			{issue.manualChecks.length === 1 ? 'this report' : 'these reports'} used distance and time only.
			Look at the photos below yourself.
			<ul>
				{#each issue.manualChecks as check (check.id)}
					<li>{check.id}: {check.reason}</li>
				{/each}
			</ul>
		</div>
		<button
			type="button"
			class="btn-outline"
			disabled={Boolean(saving)}
			onclick={() => queue.markPhotosChecked(issue.id)}
		>
			{saving?.action === 'photos-checked' ? 'Saving…' : 'Mark as checked'}
		</button>
	</div>
{/if}

{#if queue.removingIssueId === issue.id && issue.status !== 'Removed'}
	<div class="remove-wrap">
		<RemoveIssueForm issueId={issue.id} reportCount={issue.reportItems.length} />
	</div>
{/if}

<div class="issue-header">
	<div class="eyebrow">{issue.groupCode} · {issue.category}</div>
	<h1>{issue.title}</h1>
	<p class="submeta">
		{issue.street}, {issue.barangay} · {issue.reports}
		{issue.reports === 1 ? 'report' : 'reports'} · {issue.firstReportedLabel}
	</p>
</div>

<div class="detail-grid">
	<!-- Left column -->
	<div class="left-col">
		<section class="panel" aria-label="Photos from all reports">
			<h2>Photos from all reports</h2>
			{#if groupPhotos === null && loadedPhotos?.failed}
				<p class="muted-note" role="alert">Couldn’t load the photos. Trying again…</p>
			{:else if groupPhotos === null}
				<div class="photo-grid">
					{#each { length: issue.photoCount }, i (i)}
						<div class="photo-tile" title="Loading photo…"></div>
					{/each}
				</div>
			{:else if groupPhotos.length === 0}
				<p class="muted-note">No photos were attached to these reports.</p>
			{:else}
				<div class="photo-grid">
					{#each groupPhotos as photo, i (photo.id)}
						<div class="photo-tile" title="Photo {i + 1} · {photo.reportId}">
							<img src={photo.url} alt="Photo {i + 1} from report {photo.reportId}" loading="lazy" />
						</div>
					{/each}
				</div>
			{/if}
		</section>

		<section class="panel" aria-label="Resident confirmations">
			<div class="panel-head-row">
				<h2>Is it still there?</h2>
				<span class="muted-note">One answer per resident</span>
			</div>
			<div class="confirm-counts">
				<div class="confirm-stat">
					<span class="confirm-num">{issue.confirmStillThere}</span>
					<span class="confirm-label">Still there</span>
				</div>
				<div class="confirm-stat" class:flagged={issue.unreviewedFixed > 0}>
					<span class="confirm-num">{issue.confirmFixed}</span>
					<span class="confirm-label">
						Looks fixed{issue.unreviewedFixed > 0 ? ` · ${issue.unreviewedFixed} new` : ''}
					</span>
				</div>
			</div>
		</section>

		<section class="panel" aria-label="Reports in this group">
			<div class="panel-head-row">
				<h2>Reports in this group</h2>
				<span class="muted-note">Reporter names hidden</span>
			</div>

			<div class="table-wrap">
				<table class="reports-table">
					<thead>
						<tr>
							<th>REPORT</th>
							<th>SUBMITTED</th>
							<th>MATCH SCORE</th>
							<th>MERGED BY</th>
							<th class="col-action"></th>
						</tr>
					</thead>
					<tbody>
						{#each issue.reportItems as rep (rep.id)}
							<tr>
								<td class="code-cell">{rep.code}</td>
								<td class="muted-cell">{rep.submitted}</td>
								<td class="muted-cell">{rep.matchScore}</td>
								<td class="muted-cell">{rep.mergedBy}</td>
								<td class="col-action">
									{#if rep.canUnmerge}
										<button
											type="button"
											class="unmerge-link"
											disabled={Boolean(saving)}
											onclick={() => queue.unmergeReport(issue.id, rep.code)}
										>
											{saving?.reportId === rep.id ? 'Unmerging…' : 'Unmerge'}
										</button>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</section>
	</div>

	<!-- Right column -->
	<aside class="right-col">
		<section class="panel" aria-label="Priority score breakdown">
			<div class="score-head">
				<h2>Priority score</h2>
				<span class="big-score">{issue.score}</span>
			</div>

			<div class="weight-item">
				<div class="weight-row">
					<span class="weight-label">Severity <small>· weight {weights.severity.toFixed(2)}</small></span>
					<span class="weight-val">{issue.severityScore} / 5</span>
				</div>
				<div class="bar-bg">
					<div class="bar-fill" style="width: {(issue.severityScore / 5) * 100}%;"></div>
				</div>
			</div>

			<div class="weight-item">
				<div class="weight-row">
					<span class="weight-label">Public safety impact <small>· weight {weights.safety.toFixed(2)}</small></span>
					<span class="weight-val">{issue.safetyImpact}</span>
				</div>
				<div class="bar-bg">
					<div
						class="bar-fill"
						style="width: {issue.safetyImpact === 'High' ? 90 : issue.safetyImpact === 'Medium' ? 60 : 35}%;"
					></div>
				</div>
			</div>

			<div class="weight-item">
				<div class="weight-row">
					<span class="weight-label">Issue age <small>· weight {weights.age.toFixed(2)}</small></span>
					<span class="weight-val">{issue.ageDays} days</span>
				</div>
				<div class="bar-bg">
					<div class="bar-fill" style="width: {Math.min(100, issue.ageDays * 7)}%;"></div>
				</div>
			</div>

			<div class="weight-item">
				<div class="weight-row">
					<span class="weight-label">Corroborating reports <small>· weight {weights.reports.toFixed(2)}</small></span>
					<span class="weight-val">{issue.reports}</span>
				</div>
				<div class="bar-bg">
					<div class="bar-fill" style="width: {Math.min(100, issue.reports * 15)}%;"></div>
				</div>
			</div>

			<div class="severity-box">
				<label for="staff-severity" class="field-label">Severity (set by staff)</label>
				<select
					id="staff-severity"
					value={issue.severitySelect}
					onchange={({ currentTarget: select }) =>
						pick(
							select,
							() => queue.setSeverity(issue.id, select.value),
							() => issue.severitySelect
						)}
					disabled={Boolean(saving)}
					class="full-select"
				>
					<option value="4 · Major: affects traffic">4 · Major: affects traffic</option>
					<option value="3 · Moderate: night visibility">3 · Moderate: night visibility</option>
					<option value="2 · Minor: pedestrian detour">2 · Minor: pedestrian detour</option>
					<option value="1 · Low: intermittent">1 · Low: intermittent</option>
				</select>
				<p class="disclaimer">Weights shown are placeholders until agreed with the LGU.</p>
			</div>
		</section>

		<section class="panel" aria-label="Update to residents">
			<h2>Update to residents</h2>
			<textarea
				value={issue.residentUpdate}
				oninput={(e) => queue.setDraft(issue.id, e.currentTarget.value)}
				rows="3"
				class="update-textarea"
				aria-label="Update to residents"
				aria-describedby={issue.unsentUpdate ? 'unsent-update' : undefined}
			></textarea>
			{#if issue.unsentUpdate}
				<div id="unsent-update" class="unsent" class:outdated={issue.unsentUpdate.outdated}>
					<strong>Not sent yet.</strong>
					{#if issue.status === 'Removed'}
						This report was removed. Sending this would replace the reason reporters were given.
					{:else if issue.unsentUpdate.outdated}
						The update has changed since you started writing.
					{/if}
					{#if issue.unsentUpdate.current}
						Residents now see: “{issue.unsentUpdate.current}”
					{:else}
						Residents don’t see an update now.
					{/if}
					<button type="button" class="link" onclick={() => queue.discardDraft(issue.id)}>
						Discard what I wrote
					</button>
				</div>
			{/if}
			<!-- Not `disabled`, which would take the keyboard focus away. It does nothing while saving. -->
			<button
				type="button"
				class="btn-primary-full"
				aria-disabled={Boolean(saving)}
				onclick={() => queue.sendUpdate(issue.id)}
			>
				{saving?.action === 'note' ? 'Sending…' : `Send to ${everyReporter(issue.reports)}`}
			</button>
		</section>
	</aside>
</div>

<style>
	.detail-topbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 14px;
	}

	.back-link {
		background: transparent;
		border: none;
		padding: 0;
		font-size: 0.82rem;
		font-weight: 500;
		color: #2563eb;
		cursor: pointer;
	}

	.back-link:hover {
		text-decoration: underline;
	}

	.top-actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.status-select,
	.btn-outline {
		height: 32px;
		padding: 0 11px;
		border-radius: 6px;
		border: 1px solid #cbd5e1;
		background: #ffffff;
		color: #0f172a;
		font-size: 0.78rem;
		font-weight: 500;
		cursor: pointer;
	}

	.saving {
		font-size: 0.78rem;
		color: #64748b;
	}

	button:disabled,
	button[aria-disabled='true'],
	select:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.btn-outline:hover {
		background: #f1f5f9;
	}

	.btn-danger {
		color: #b91c1c;
		border-color: #fecaca;
	}

	.btn-danger:hover {
		background: #fef2f2;
	}

	.remove-wrap {
		margin-bottom: 16px;
	}

	.fixed-banner {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		background: #ecfdf5;
		border: 1px solid #a7f3d0;
		color: #065f46;
		padding: 10px 14px;
		border-radius: 7px;
		font-size: 0.8rem;
		margin-bottom: 14px;
	}

	.banner-actions {
		display: flex;
		gap: 6px;
		flex-shrink: 0;
	}

	.confirm-counts {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	.confirm-stat {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 10px 12px;
		border: 1px solid #e2e8f0;
		border-radius: 7px;
	}

	.confirm-stat.flagged {
		border-color: #a7f3d0;
		background: #ecfdf5;
	}

	.confirm-num {
		font-size: 1.3rem;
		font-weight: 700;
		color: #0f172a;
	}

	.confirm-label {
		font-size: 0.74rem;
		color: #64748b;
	}

	.manual-banner {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		background: #fffbeb;
		border: 1px solid #fde68a;
		color: #92400e;
		padding: 10px 14px;
		border-radius: 7px;
		font-size: 0.8rem;
		margin-bottom: 14px;
	}

	.manual-banner ul {
		margin: 4px 0 0;
		padding-left: 18px;
	}

	.manual-banner .btn-outline {
		flex-shrink: 0;
	}

	.issue-header {
		margin-bottom: 18px;
	}

	.eyebrow {
		font-size: 0.76rem;
		color: #64748b;
		margin-bottom: 4px;
	}

	h1 {
		margin: 0;
		font-size: 1.5rem;
		font-weight: 700;
		color: #0f172a;
	}

	.submeta {
		margin: 5px 0 0;
		font-size: 0.82rem;
		color: #64748b;
	}

	.detail-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 290px;
		gap: 16px;
		align-items: start;
	}

	.left-col,
	.right-col {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.panel {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 16px 18px;
	}

	h2 {
		margin: 0 0 12px;
		font-size: 0.9rem;
		font-weight: 700;
		color: #0f172a;
	}

	.photo-grid {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 10px;
	}

	.photo-tile {
		aspect-ratio: 4 / 3;
		background: #d6d3cd;
		border-radius: 6px;
		overflow: hidden;
		display: block;
	}

	.photo-tile img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.panel-head-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 10px;
	}

	.panel-head-row h2 {
		margin: 0;
	}

	.muted-note {
		font-size: 0.72rem;
		color: #94a3b8;
	}

	.table-wrap {
		overflow-x: auto;
	}

	.reports-table {
		width: 100%;
		border-collapse: collapse;
		text-align: left;
	}

	.reports-table th {
		font-size: 0.66rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		color: #64748b;
		padding: 9px 10px;
		border-bottom: 1px solid #e2e8f0;
	}

	.reports-table td {
		padding: 10px;
		border-bottom: 1px solid #f1f5f9;
		font-size: 0.78rem;
	}

	.reports-table tbody tr:last-child td {
		border-bottom: none;
	}

	.code-cell {
		font-weight: 500;
		color: #0f172a;
	}

	.muted-cell {
		color: #64748b;
	}

	.col-action {
		text-align: right;
		width: 84px;
	}

	.unmerge-link {
		background: transparent;
		border: none;
		padding: 0;
		font-size: 0.76rem;
		color: #2563eb;
		cursor: pointer;
	}

	.unmerge-link:hover {
		text-decoration: underline;
	}

	.score-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	.score-head h2 {
		margin: 0;
	}

	.big-score {
		font-size: 1.5rem;
		font-weight: 700;
		color: #0f172a;
	}

	.weight-item {
		margin-bottom: 12px;
	}

	.weight-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.76rem;
		margin-bottom: 5px;
	}

	.weight-label {
		color: #334155;
		font-weight: 500;
	}

	.weight-label small {
		color: #94a3b8;
		font-weight: 400;
	}

	.weight-val {
		color: #0f172a;
		font-weight: 700;
	}

	.bar-bg {
		height: 5px;
		background: #e2e8f0;
		border-radius: 999px;
		overflow: hidden;
	}

	.bar-fill {
		height: 100%;
		background: #1d4ed8;
		border-radius: 999px;
	}

	.severity-box {
		border-top: 1px solid #f1f5f9;
		padding-top: 12px;
		margin-top: 6px;
	}

	.field-label {
		display: block;
		font-size: 0.74rem;
		font-weight: 600;
		color: #334155;
		margin-bottom: 6px;
	}

	.full-select {
		width: 100%;
		height: 34px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid #cbd5e1;
		background: #ffffff;
		font-size: 0.78rem;
		color: #0f172a;
	}

	.disclaimer {
		margin: 8px 0 0;
		font-size: 0.68rem;
		line-height: 1.35;
		color: #94a3b8;
	}

	.update-textarea {
		width: 100%;
		border: 1px solid #cbd5e1;
		border-radius: 6px;
		padding: 9px 10px;
		font-family: inherit;
		font-size: 0.78rem;
		line-height: 1.4;
		color: #0f172a;
		resize: vertical;
		margin-bottom: 10px;
	}

	.unsent {
		margin-bottom: 10px;
		font-size: 0.72rem;
		line-height: 1.4;
		color: #64748b;
		overflow-wrap: anywhere;
	}

	.unsent.outdated {
		color: #92400e;
	}

	.link {
		background: transparent;
		border: none;
		padding: 0;
		font-size: inherit;
		color: #2563eb;
		cursor: pointer;
	}

	.link:hover {
		text-decoration: underline;
	}

	.btn-primary-full {
		width: 100%;
		height: 36px;
		border: none;
		border-radius: 6px;
		background: #1d4ed8;
		color: #ffffff;
		font-size: 0.78rem;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-primary-full:hover {
		background: #1e40af;
	}
</style>