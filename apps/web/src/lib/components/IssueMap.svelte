<script lang="ts">
	import 'leaflet/dist/leaflet.css';
	import L from 'leaflet';
	import type { IssueGroup } from '#lib/state/queue.svelte.ts';
	import { scoreColor } from '#lib/state/queue.svelte.ts';

	let {
		items,
		onSelect,
		interactive = true
	}: {
		/** Issue groups to pin; ones without GPS are skipped. */
		items: IssueGroup[];
		onSelect?: (id: string) => void;
		/** False for the small preview card: no zoom controls or scroll-wheel zoom. */
		interactive?: boolean;
	} = $props();

	/** Cebu City, for when no group has GPS yet. */
	const DEFAULT_CENTER: L.LatLngTuple = [10.3157, 123.8854];

	let container: HTMLDivElement;
	let map: L.Map | undefined;
	let layer: L.LayerGroup | undefined;
	/** The pinned groups last fitted to, so live updates don't keep resetting the view. */
	let fittedKey = '';

	const pinned = $derived(items.filter((i) => i.location));

	$effect(() => {
		map = L.map(container, {
			center: DEFAULT_CENTER,
			zoom: 13,
			zoomControl: interactive,
			scrollWheelZoom: interactive,
			attributionControl: true
		});
		L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
			maxZoom: 19,
			attribution: '&copy; OpenStreetMap contributors'
		}).addTo(map);
		layer = L.layerGroup().addTo(map);
		// The container can size after mount (grid layout); let Leaflet re-measure.
		const observer = new ResizeObserver(() => map?.invalidateSize());
		observer.observe(container);
		return () => {
			observer.disconnect();
			map?.remove();
			map = undefined;
			layer = undefined;
			fittedKey = '';
		};
	});

	$effect(() => {
		const groups = pinned;
		if (!map || !layer) return;
		layer.clearLayers();
		for (const group of groups) {
			const { latitude, longitude } = group.location!;
			const size = Math.min(44, 26 + group.reports * 3);
			const icon = L.divIcon({
				className: 'issue-pin-wrap',
				html: `<span class="issue-pin" style="width:${size}px;height:${size}px;background:${scoreColor(group.score)}">${group.reports}</span>`,
				iconSize: [size, size],
				iconAnchor: [size / 2, size / 2]
			});
			// Built as text, not HTML: the description is the resident's own words.
			const tip = document.createElement('div');
			const strong = document.createElement('strong');
			strong.textContent = group.title;
			tip.append(
				strong,
				document.createElement('br'),
				`${group.category} · ${group.street}, ${group.barangay}`,
				document.createElement('br'),
				`Score ${group.score} · ${group.reports} ${group.reports === 1 ? 'report' : 'reports'} · ${group.status}`
			);
			const marker = L.marker([latitude, longitude], {
				icon,
				zIndexOffset: group.score,
				keyboard: true,
				title: group.title
			})
				.bindTooltip(tip, { direction: 'top', offset: [0, -size / 2] })
				.addTo(layer);
			if (onSelect) marker.on('click', () => onSelect(group.id));
		}

		const key = groups.map((g) => g.id).sort().join(',');
		if (key !== fittedKey) {
			fittedKey = key;
			if (groups.length === 1) {
				map.setView([groups[0].location!.latitude, groups[0].location!.longitude], 16);
			} else if (groups.length > 1) {
				map.fitBounds(
					L.latLngBounds(groups.map((g) => [g.location!.latitude, g.location!.longitude])),
					{ padding: [28, 28], maxZoom: 16 }
				);
			}
		}
	});
</script>

<div class="map" bind:this={container}></div>

<style>
	.map {
		width: 100%;
		height: 100%;
		min-height: 200px;
		border-radius: 8px;
		overflow: hidden;
		background: #e5e7eb;
		/* Keep Leaflet's panes under the app's own overlays. */
		isolation: isolate;
	}

	:global(.issue-pin-wrap) {
		background: transparent;
		border: none;
	}

	:global(.issue-pin) {
		display: grid;
		place-items: center;
		border-radius: 999px;
		border: 2px solid #ffffff;
		box-shadow: 0 1px 4px rgba(15, 23, 42, 0.35);
		color: #ffffff;
		font-size: 0.75rem;
		font-weight: 700;
		cursor: pointer;
	}
</style>
