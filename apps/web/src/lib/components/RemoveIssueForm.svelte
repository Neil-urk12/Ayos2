<script lang="ts">
	import { queue } from '#lib/state/queue.svelte.ts';

	let {
		issueId,
		reportCount = 1,
		onCancel
	}: { issueId: string; reportCount?: number; onCancel: () => void } = $props();

	let reason = $state('');
	let busy = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		const done = await queue.removeIssue(issueId, reason);
		busy = false;
		if (done) {
			reason = '';
			onCancel();
		}
	}
</script>

<form class="remove-form" onsubmit={submit} aria-label="Remove report {issueId}">
	<p class="remove-title">Remove {issueId} as invalid?</p>
	<p class="remove-hint">
		{reportCount > 1 ? `All ${reportCount} reports in this group` : 'The report'} will be hidden from
		the public map and list, and left out of the queue, duplicate review and analytics. Reporters
		are notified with your reason. You can restore it from All reports.
	</p>
	<label class="remove-label" for="remove-reason-{issueId}">Reason (sent to reporters)</label>
	<textarea
		id="remove-reason-{issueId}"
		bind:value={reason}
		rows="2"
		maxlength="500"
		placeholder="e.g. Photo doesn't show a road problem"
		required
	></textarea>
	<div class="remove-actions">
		<button type="button" class="btn-cancel" onclick={onCancel} disabled={busy}>Cancel</button>
		<button type="submit" class="btn-remove" disabled={busy || !reason.trim()}>
			{busy ? 'Removing…' : 'Remove report'}
		</button>
	</div>
</form>

<style>
	.remove-form {
		border: 1px solid #fecaca;
		background: #fef2f2;
		border-radius: 8px;
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.remove-title {
		margin: 0;
		font-size: 0.88rem;
		font-weight: 700;
		color: #991b1b;
	}

	.remove-hint {
		margin: 0;
		font-size: 0.76rem;
		color: #7f1d1d;
	}

	.remove-label {
		font-size: 0.74rem;
		font-weight: 600;
		color: #475569;
	}

	textarea {
		width: 100%;
		box-sizing: border-box;
		border: 1px solid #cbd5e1;
		border-radius: 6px;
		padding: 8px 10px;
		font: inherit;
		font-size: 0.82rem;
		resize: vertical;
		background: #ffffff;
	}

	.remove-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.btn-cancel,
	.btn-remove {
		height: 32px;
		padding: 0 12px;
		border-radius: 6px;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-cancel {
		border: 1px solid #cbd5e1;
		background: #ffffff;
		color: #1e293b;
	}

	.btn-remove {
		border: 1px solid #b91c1c;
		background: #dc2626;
		color: #ffffff;
	}

	.btn-remove:disabled,
	.btn-cancel:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
</style>
