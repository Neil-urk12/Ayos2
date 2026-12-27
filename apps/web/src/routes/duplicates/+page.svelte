<script lang="ts">
	import LocationRadiusCard from '#lib/components/LocationRadiusCard.svelte';
	import { duplicates } from '#lib/state/duplicates.svelte.ts';
	import { photos } from '#lib/state/photos.svelte.ts';

	const item = $derived(duplicates.current);
	$effect(() => duplicates.show(duplicates.currentIndex));

	/** Holding Enter down clicks again and again, which would decide on the next suggestions too. */
	const ignoreHeldEnter = (event: KeyboardEvent) => {
		if (event.repeat && event.key === 'Enter') event.preventDefault();
	};

	// Strings, so the effect only reruns for other reports, not every time the reports change.
	const newId = $derived(item?.newReport.code ?? '');
	const groupId = $derived(item?.existingGroup.code ?? '');
	$effect(() => photos.watch([newId, groupId].filter(Boolean)));
	// The API sends the photos of a whole group, and other reports may be merged into the new one.
	const newPhotos = $derived(
		photos.of(newId)?.photos?.filter((photo) => photo.reportId === newId) ?? null
	);
	const groupPhotos = $derived(photos.of(groupId)?.photos ?? null);

	const waitingText = (id: string) =>
		photos.of(id)?.failed ? 'Couldn’t load the photos. Trying again…' : 'Loading photos…';
	const groupPhoto = $derived(
		groupPhotos && groupPhotos.length > 0
			? groupPhotos[duplicates.activePhotoIndex % groupPhotos.length]
			: undefined
	);
	const distancePct = $derived(
		item
			? Math.min(100, Math.round((item.metrics.distanceMeters / item.metrics.maxRadiusMeters) * 100))
			: 0
	);
	const timeGapPct = $derived(
		item
			? Math.min(
					100,
					Math.max(12, Math.round((item.metrics.timeGapDays / item.metrics.maxWindowDays) * 100))
				)
			: 0
	);
</script>

<svelte:window onkeydown={ignoreHeldEnter} />

<div class="page-head">
	<div>
		<h1>Duplicate review</h1>
		<p class="subtitle">The system suggests matches. Nothing is merged until you confirm.</p>
	</div>
	<div class="counter">
		Suggestion <strong>{duplicates.displayNumber}</strong> of <strong>{duplicates.totalCount}</strong>
	</div>
</div>

{#if !item}
	<p class="empty">No duplicate suggestions right now.</p>
{:else}
<div class="review-grid">
	<!-- Left column: Action bar + side-by-side report comparison -->
	<div class="left-stack">
		<!-- Action bar. Above the reports, and with the button that isn't always there last, so that the
		     next suggestion doesn't put another button under the mouse. -->
		<div class="action-card">
			<div class="nav-row">
				<button type="button" class="btn-link" onclick={() => duplicates.previous()}>
					← Previous suggestion
				</button>
				<span class="saving" role="status">{duplicates.saving ? 'Saving…' : ''}</span>
				<button
					type="button"
					class="btn-link"
					aria-disabled={!duplicates.ready}
					onclick={() => duplicates.resolve('skipped')}
				>
					Skip for now
				</button>
			</div>
			<!-- Not `disabled`, which would take the keyboard focus away. They do nothing until it’s ready. -->
			<div class="action-buttons">
				<button
					type="button"
					class="btn-secondary"
					aria-disabled={!duplicates.ready}
					onclick={() => duplicates.resolve('rejected')}
				>
					Not a duplicate
				</button>
				<button
					type="button"
					class="btn-secondary"
					aria-disabled={!duplicates.ready}
					onclick={() => duplicates.resolve('recurrence')}
				>
					Recurrence of a fixed issue
				</button>
				{#if item.existingGroup.status !== 'Resolved'}
					<button
						type="button"
						class="btn-primary"
						aria-disabled={!duplicates.ready}
						onclick={() => duplicates.resolve('confirmed')}
					>
						Confirm duplicate · merge into {item.existingGroup.code}
					</button>
				{/if}
			</div>
		</div>

		<div class="compare-grid">
			<!-- New report card -->
			<article class="report-card">
				<div class="photo-box">
					{#if newPhotos && newPhotos.length > 0}
						<img
							class="photo-img"
							src={newPhotos[0].url}
							alt="Photo from new report {item.newReport.code}"
						/>
					{:else}
						<span class="photo-placeholder">
							{newPhotos === null ? waitingText(newId) : 'No photo attached'}
						</span>
					{/if}
					<span class="pill-tag">New report · {item.newReport.code}</span>
				</div>
				<div class="card-body">
					<h3>{item.newReport.quote}</h3>
					<p class="meta">{item.newReport.category} · {item.newReport.street} · {item.newReport.reportedAt}</p>
					<p class="meta">{item.newReport.gpsAccuracy} · {item.newReport.note}</p>
				</div>
			</article>

			<!-- Existing group card -->
			<article class="report-card">
				<div class="photo-box">
					<span class="pill-tag">
						Existing group · {item.existingGroup.code} · {item.existingGroup.reportCount}
						{item.existingGroup.reportCount === 1 ? 'report' : 'reports'}
					</span>
					{#if groupPhoto && groupPhotos}
						<img
							class="photo-img"
							src={groupPhoto.url}
							alt="Photo from report {groupPhoto.reportId} in group {item.existingGroup.code}"
						/>
						<button
							type="button"
							class="photo-counter-btn"
							onclick={() => duplicates.nextPhoto()}
							title="Cycle group photos"
						>
							{(duplicates.activePhotoIndex % groupPhotos.length) + 1} / {groupPhotos.length} photos
						</button>
					{:else}
						<span class="photo-placeholder">
							{groupPhotos === null ? waitingText(groupId) : 'No photos attached'}
						</span>
					{/if}
				</div>
				<div class="card-body">
					<h3>{item.existingGroup.title}</h3>
					<p class="meta">
						{item.existingGroup.category} · {item.existingGroup.street} · first reported {item.existingGroup.firstReported}
					</p>
					<p class="meta">Status: {item.existingGroup.status}</p>
				</div>
			</article>
		</div>
	</div>

	<!-- Right column: Why it was suggested + Schematic Location card -->
	<aside class="right-stack">
		<section class="why-card">
			<div class="why-head">
				<h2>Why it was suggested</h2>
				<span class="likely-pill">{item.metrics.badge}</span>
			</div>

			<div class="metric-block">
				<div class="metric-row">
					<span class="metric-label">Image similarity</span>
					<span class="metric-val">
						{item.metrics.imageSimilarity === null ? '—' : item.metrics.imageSimilarity.toFixed(2)}
					</span>
				</div>
				<div class="track">
					<div class="fill" style="width: {(item.metrics.imageSimilarity ?? 0) * 100}%;"></div>
				</div>
				{#if item.metrics.imageSimilarity === null && item.metrics.manualCheck}
					<p class="metric-hint manual-hint" role="alert">
						Needs manual check: {item.metrics.manualCheck}. Compare the photos yourself.
					</p>
				{:else}
					<p class="metric-hint">
						{item.metrics.imageSimilarity === null
							? 'Not compared: no photo score for this pair yet'
							: 'Photo embeddings compared by cosine similarity'}
					</p>
				{/if}
			</div>

			<div class="metric-block">
				<div class="metric-row">
					<span class="metric-label">Distance</span>
					<span class="metric-val">{item.metrics.distanceMeters} m</span>
				</div>
				<div class="track">
					<div class="fill" style="width: {distancePct}%;"></div>
				</div>
				<p class="metric-hint">Inside the {item.metrics.maxRadiusMeters} m cluster radius</p>
			</div>

			<div class="metric-block">
				<div class="metric-row">
					<span class="metric-label">Time gap</span>
					<span class="metric-val">{item.metrics.timeGapDays} days</span>
				</div>
				<div class="track">
					<div class="fill" style="width: {timeGapPct}%;"></div>
				</div>
				<p class="metric-hint">
					Inside the {item.metrics.maxWindowDays}-day window; older matches flag as recurrence
				</p>
			</div>

			<div class="score-footer">
				<div class="combined-row">
					<span class="combined-label">Combined match score</span>
					<span class="combined-val">{item.metrics.combinedScore.toFixed(2)}</span>
				</div>
				<p class="metric-hint">
					Suggested at 0.75 and above. Thresholds are set during evaluation.
				</p>
			</div>
		</section>

		<LocationRadiusCard
			groupCode={item.existingGroup.code}
			newDot={item.schematicCoords.newDot}
			groupDot={item.schematicCoords.groupDot}
			radiusMeters={item.metrics.maxRadiusMeters}
		/>
	</aside>
</div>
{/if}

<style>
	.empty {
		padding: 40px 0;
		text-align: center;
		font-size: 0.9rem;
		color: #64748b;
	}

	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 18px;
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

	.counter {
		font-size: 0.84rem;
		color: #64748b;
		padding-top: 6px;
	}

	.counter strong {
		color: #0f172a;
	}

	.review-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 290px;
		gap: 16px;
		align-items: start;
	}

	.left-stack,
	.right-stack {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.compare-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px;
	}

	.report-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 10px;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	.photo-box {
		position: relative;
		height: 245px;
		background: #d6d3cd;
		display: grid;
		place-items: center;
		padding: 12px;
	}

	.photo-img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.photo-placeholder {
		font-size: 0.78rem;
		color: #57534e;
	}

	.pill-tag {
		position: absolute;
		z-index: 1;
		top: 12px;
		left: 12px;
		background: #1e293b;
		color: #ffffff;
		font-size: 0.7rem;
		font-weight: 600;
		padding: 4px 9px;
		border-radius: 5px;
	}

	.photo-counter-btn {
		position: absolute;
		z-index: 1;
		bottom: 10px;
		right: 10px;
		background: rgba(255, 255, 255, 0.92);
		border: 1px solid #cbd5e1;
		border-radius: 5px;
		padding: 3px 8px;
		font-size: 0.72rem;
		font-weight: 600;
		color: #0f172a;
		cursor: pointer;
	}

	.photo-counter-btn:hover {
		background: #ffffff;
	}

	.card-body {
		padding: 14px 16px 16px;
	}

	.card-body h3 {
		margin: 0 0 6px;
		font-size: 0.92rem;
		font-weight: 700;
		color: #0f172a;
	}

	.meta {
		margin: 3px 0 0;
		font-size: 0.76rem;
		color: #64748b;
	}

	.action-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 10px;
		padding: 14px 16px;
	}

	.action-buttons {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}

	.btn-primary {
		background: #1d4ed8;
		color: #ffffff;
		border: none;
		border-radius: 7px;
		padding: 9px 15px;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-primary:hover {
		background: #1e40af;
	}

	.btn-secondary {
		background: #ffffff;
		color: #1e293b;
		border: 1px solid #cbd5e1;
		border-radius: 7px;
		padding: 8px 14px;
		font-size: 0.8rem;
		font-weight: 500;
		cursor: pointer;
	}

	.btn-secondary:hover {
		background: #f8fafc;
	}

	button[aria-disabled='true'] {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.saving {
		font-size: 0.78rem;
		color: #64748b;
	}

	.nav-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	.btn-link {
		background: transparent;
		border: none;
		color: #1d4ed8;
		font-size: 0.78rem;
		font-weight: 500;
		text-decoration: underline;
		cursor: pointer;
		padding: 0;
	}

	.why-card {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 10px;
		padding: 16px;
	}

	.why-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 14px;
	}

	.why-head h2 {
		margin: 0;
		font-size: 0.92rem;
		font-weight: 700;
		color: #0f172a;
	}

	.likely-pill {
		background: #fef3c7;
		color: #b45309;
		font-size: 0.68rem;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 999px;
	}

	.metric-block {
		margin-bottom: 13px;
	}

	.metric-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.78rem;
		margin-bottom: 5px;
	}

	.metric-label {
		color: #334155;
		font-weight: 500;
	}

	.metric-val {
		color: #0f172a;
		font-weight: 700;
	}

	.track {
		height: 5px;
		background: #e2e8f0;
		border-radius: 999px;
		overflow: hidden;
	}

	.fill {
		height: 100%;
		background: #1d4ed8;
		border-radius: 999px;
	}

	.metric-hint {
		margin: 4px 0 0;
		font-size: 0.7rem;
		line-height: 1.35;
		color: #94a3b8;
	}

	.metric-hint.manual-hint {
		color: #92400e;
		font-weight: 600;
	}

	.score-footer {
		border-top: 1px solid #f1f5f9;
		padding-top: 12px;
		margin-top: 4px;
	}

	.combined-row {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
	}

	.combined-label {
		font-size: 0.8rem;
		font-weight: 600;
		color: #0f172a;
	}

	.combined-val {
		font-size: 1.3rem;
		font-weight: 700;
		color: #0f172a;
	}
</style>