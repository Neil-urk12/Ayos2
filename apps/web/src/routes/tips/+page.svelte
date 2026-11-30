<script lang="ts">
	import { staff } from '#lib/state/auth.svelte.ts';
	import {
		audienceLabels,
		iconLabels,
		LIMITS,
		tipIcons,
		tips,
		type Audience,
		type Tip,
		type TipDraft
	} from '#lib/state/tips.svelte.ts';

	$effect(() => tips.start());

	/** The open form: a new tip (id null) or the tip being edited. */
	let editing = $state<{ id: string | null; draft: TipDraft } | null>(null);
	let confirmingDelete = $state<string | null>(null);

	const blank = (audience: Audience = 'motorists'): TipDraft => ({
		audience,
		order: tips.nextOrder(audience),
		icon: 'shield',
		category: '',
		title: '',
		body: ''
	});

	function startAdd(audience?: Audience) {
		confirmingDelete = null;
		editing = { id: null, draft: blank(audience) };
	}

	function startEdit(tip: Tip) {
		confirmingDelete = null;
		const { id, ...draft } = tip;
		editing = { id, draft };
	}

	/** Moving a new tip to another tab puts it at the end of that tab. */
	function changeAudience(audience: Audience) {
		if (!editing) return;
		editing.draft.audience = audience;
		if (!editing.id) editing.draft.order = tips.nextOrder(audience);
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!editing) return;
		if (await tips.save(editing.draft, editing.id ?? undefined)) editing = null;
	}

	async function confirmDelete(tip: Tip) {
		if (await tips.remove(tip)) {
			confirmingDelete = null;
			if (editing?.id === tip.id) editing = null;
		}
	}
</script>

<svelte:head>
	<title>Safety tips · AYOS Engineering</title>
</svelte:head>

<div class="page-head">
	<div>
		<h1>Safety tips</h1>
		<p class="subtitle">
			Road safety tips residents see on the app's Safety tips tab, grouped by road user. Changes
			show in the app right away.
		</p>
	</div>

	{#if staff.isAdmin}
		<div class="controls">
			<button type="button" class="btn-primary" onclick={() => startAdd()} disabled={tips.saving}>
				Add tip
			</button>
		</div>
	{/if}
</div>

{#if !staff.isAdmin}
	<div class="notice" role="note">
		<span>View only. Only LGU admins (role “admin” on their user profile) can add, edit, or delete tips.</span>
	</div>
{/if}

{#if tips.notice}
	<div class="notice" class:error={tips.notice.isError} role={tips.notice.isError ? 'alert' : 'status'}>
		<span>{tips.notice.text}</span>
		<button type="button" class="notice-close" onclick={() => (tips.notice = null)}>Dismiss</button>
	</div>
{/if}

{#if tips.error}
	<div class="notice error" role="alert"><span>{tips.error}</span></div>
{/if}

{#if editing}
	<form class="panel editor" onsubmit={submit} aria-label={editing.id ? 'Edit tip' : 'New tip'}>
		<h2>{editing.id ? 'Edit tip' : 'New tip'}</h2>

		<div class="form-grid">
			<label class="field">
				<span>Road user tab</span>
				<select
					class="input"
					value={editing.draft.audience}
					onchange={(e) => changeAudience(e.currentTarget.value as Audience)}
				>
					{#each Object.entries(audienceLabels) as [value, label] (value)}
						<option {value}>{label}</option>
					{/each}
				</select>
			</label>

			<label class="field">
				<span>Category</span>
				<input
					class="input"
					bind:value={editing.draft.category}
					maxlength={LIMITS.category}
					placeholder="e.g. Road damage"
					required
				/>
			</label>

			<label class="field">
				<span>Icon</span>
				<select class="input" bind:value={editing.draft.icon}>
					{#each tipIcons as icon (icon)}
						<option value={icon}>{iconLabels[icon]}</option>
					{/each}
				</select>
			</label>

			<label class="field">
				<span>Position in tab</span>
				<input class="input" type="number" min="0" step="1" bind:value={editing.draft.order} required />
			</label>
		</div>

		<label class="field">
			<span>Title</span>
			<input
				class="input"
				bind:value={editing.draft.title}
				maxlength={LIMITS.title}
				placeholder="e.g. Slow down near wet or shaded potholes"
				required
			/>
		</label>

		<label class="field">
			<span>
				Tip text
				<small>{editing.draft.body.length} / {LIMITS.body}</small>
			</span>
			<textarea
				class="input"
				rows="3"
				bind:value={editing.draft.body}
				maxlength={LIMITS.body}
				required
			></textarea>
		</label>

		<div class="editor-actions">
			<button type="button" class="btn-secondary" onclick={() => (editing = null)} disabled={tips.saving}>
				Cancel
			</button>
			<button type="submit" class="btn-primary" disabled={tips.saving}>
				{tips.saving ? 'Saving…' : editing.id ? 'Save changes' : 'Add tip'}
			</button>
		</div>
	</form>
{/if}

{#if !tips.loaded}
	<p class="empty">Loading tips…</p>
{:else if tips.items.length === 0 && !tips.error}
	<div class="notice" role="note">
		<span>
			No tips in Firestore yet, so the app shows its built-in tips. Add one here, or copy the
			built-in set with <code>pnpm seed</code> in <code>apps/web</code>.
		</span>
	</div>
{/if}

<div class="groups">
	{#each tips.byAudience as group (group.audience)}
		{#if group.tips.length > 0 || group.audience !== 'all'}
			<section class="panel" aria-label="{audienceLabels[group.audience]} tips">
				<div class="panel-head">
					<h2>{audienceLabels[group.audience]} <span class="count">{group.tips.length}</span></h2>
					{#if staff.isAdmin}
						<button type="button" class="btn-link" onclick={() => startAdd(group.audience)}>
							+ Add to {audienceLabels[group.audience].split(' ')[0]}
						</button>
					{/if}
				</div>

				{#if group.tips.length === 0}
					<p class="empty">No tips for this tab yet.</p>
				{:else}
					<ol class="tip-list">
						{#each group.tips as tip (tip.id)}
							<li class="tip" class:active={editing?.id === tip.id}>
								<div class="tip-order" title="Position in tab">{tip.order}</div>
								<div class="tip-body">
									<div class="tip-meta">{tip.category} · {iconLabels[tip.icon].split(' (')[0]} icon</div>
									<div class="tip-title">{tip.title}</div>
									<p class="tip-text">{tip.body}</p>
								</div>
								{#if staff.isAdmin}
									<div class="tip-actions">
										{#if confirmingDelete === tip.id}
											<span class="confirm-text">Delete this tip?</span>
											<button type="button" class="btn-danger" onclick={() => confirmDelete(tip)} disabled={tips.saving}>
												Delete
											</button>
											<button type="button" class="btn-secondary small" onclick={() => (confirmingDelete = null)}>
												Keep
											</button>
										{:else}
											<button type="button" class="btn-secondary small" onclick={() => startEdit(tip)}>
												Edit
											</button>
											<button
												type="button"
												class="btn-secondary small danger-text"
												onclick={() => (confirmingDelete = tip.id)}
											>
												Delete
											</button>
										{/if}
									</div>
								{/if}
							</li>
						{/each}
					</ol>
				{/if}
			</section>
		{/if}
	{/each}
</div>

<style>
	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 14px;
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
		gap: 8px;
		flex-shrink: 0;
	}

	.btn-secondary,
	.btn-primary,
	.btn-danger {
		height: 34px;
		padding: 0 14px;
		border-radius: 6px;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-secondary.small,
	.btn-danger {
		height: 30px;
		padding: 0 10px;
		font-size: 0.76rem;
	}

	.btn-secondary {
		border: 1px solid #cbd5e1;
		background: #ffffff;
		color: #1e293b;
	}

	.btn-secondary:hover {
		background: #f1f5f9;
	}

	.btn-secondary.danger-text {
		color: #b91c1c;
	}

	.btn-primary {
		border: none;
		background: #1d4ed8;
		color: #ffffff;
	}

	.btn-primary:hover:not(:disabled) {
		background: #1e40af;
	}

	.btn-danger {
		border: 1px solid #b91c1c;
		background: #dc2626;
		color: #ffffff;
	}

	.btn-primary:disabled,
	.btn-danger:disabled,
	.btn-secondary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.btn-link {
		border: none;
		background: none;
		color: #1d4ed8;
		font-size: 0.78rem;
		font-weight: 600;
		cursor: pointer;
		padding: 0;
	}

	.notice {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		background: #eff6ff;
		border: 1px solid #bfdbfe;
		color: #1e40af;
		padding: 10px 14px;
		border-radius: 8px;
		font-size: 0.82rem;
		margin-bottom: 16px;
	}

	.notice.error {
		background: #fef2f2;
		border-color: #fecaca;
		color: #b91c1c;
	}

	.notice-close {
		border: none;
		background: none;
		color: inherit;
		font-size: 0.78rem;
		font-weight: 600;
		cursor: pointer;
	}

	code {
		font-size: 0.78rem;
		background: rgba(15, 23, 42, 0.06);
		padding: 1px 5px;
		border-radius: 4px;
	}

	.panel {
		background: #ffffff;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		padding: 18px 20px;
	}

	.panel h2 {
		margin: 0;
		font-size: 0.94rem;
		font-weight: 700;
		color: #0f172a;
	}

	.editor {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin-bottom: 18px;
		border-color: #bfdbfe;
	}

	.form-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 12px;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 5px;
		font-size: 0.76rem;
		font-weight: 600;
		color: #475569;
	}

	.field small {
		font-weight: 500;
		color: #94a3b8;
		margin-left: 6px;
	}

	.input {
		height: 34px;
		padding: 0 10px;
		border: 1px solid #cbd5e1;
		border-radius: 6px;
		background: #ffffff;
		color: #0f172a;
		font: inherit;
		font-size: 0.82rem;
		font-weight: 400;
		box-sizing: border-box;
		width: 100%;
	}

	textarea.input {
		height: auto;
		padding: 8px 10px;
		resize: vertical;
	}

	.editor-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.groups {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.panel-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 12px;
	}

	.count {
		display: inline-block;
		margin-left: 6px;
		padding: 1px 8px;
		border-radius: 999px;
		background: #f1f5f9;
		color: #475569;
		font-size: 0.72rem;
		font-weight: 600;
	}

	.empty {
		margin: 0;
		font-size: 0.8rem;
		color: #94a3b8;
	}

	.tip-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}

	.tip {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		padding: 12px 0;
		border-top: 1px solid #f1f5f9;
	}

	.tip:first-child {
		border-top: none;
		padding-top: 0;
	}

	.tip.active {
		background: #f8fafc;
	}

	.tip-order {
		width: 26px;
		height: 26px;
		flex-shrink: 0;
		display: grid;
		place-items: center;
		border-radius: 6px;
		background: #eff6ff;
		color: #1d4ed8;
		font-size: 0.76rem;
		font-weight: 700;
	}

	.tip-body {
		flex: 1;
		min-width: 0;
	}

	.tip-meta {
		font-size: 0.72rem;
		color: #64748b;
	}

	.tip-title {
		font-size: 0.86rem;
		font-weight: 600;
		color: #0f172a;
		margin: 2px 0 4px;
	}

	.tip-text {
		margin: 0;
		font-size: 0.8rem;
		color: #334155;
		line-height: 1.45;
	}

	.tip-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.confirm-text {
		font-size: 0.76rem;
		font-weight: 600;
		color: #b91c1c;
	}

	@media (max-width: 900px) {
		.form-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}

		.tip {
			flex-wrap: wrap;
		}
	}
</style>
