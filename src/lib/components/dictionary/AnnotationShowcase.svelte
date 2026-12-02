<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import type { Parameter } from '@/types/types';
	import { createEventDispatcher } from 'svelte';
	import { X } from 'lucide-svelte';
	import ProposedBadge from './ProposedBadge.svelte';

	export let data: Parameter[] = [];
	export let removable = false;
	export let proposedIds: number[] = [];
	// Tiles que abrem o menu da categoria ao clicar.
	export let clickable = false;
	export let activeId: number | null = null;
	export let emptyText = 'Selecione parâmetros abaixo para pesquisar...';
	// Com isto, um grupo sem imagem própria mostra as imagens dos seus valores em vez do nome.
	export let allParameters: Parameter[] = [];

	const dispatch = createEventDispatcher<{
		remove: number;
		select: { id: number; tipo: string | null };
	}>();
	const orderedKeys: string[] = [
		'configuracao',
		'localizacao',
		'orientacao',
		'movimento',
		'expressao facial',
	];

	function childrenWithImage(parameter: Parameter) {
		return allParameters.filter((p) => p.parent === parameter.code && p.image);
	}

	// Make this reactive
	$: filteredData = orderedKeys.flatMap((tipo) =>
		data.filter((param) => param.tipo === tipo && param.code !== 'F000')
	);
</script>

<div class="flex w-full min-w-0 flex-1">
	<Card.Root
		class={`flex w-full min-w-0 flex-1 rounded-l-lg rounded-r-none border border-brand-border bg-brand-white dark:bg-brand-surface ${
			filteredData.length > 0 || clickable ? 'min-h-28' : 'h-10'
		}`}
	>
		<Card.Content class="flex w-full min-w-0 flex-1 items-center justify-start px-3 py-3 sm:px-4">
			{#if filteredData.length > 0}
				<div class="max-h-[min(17rem,45vh)] w-full min-w-0 pr-1">
					<div class="showcase-grid">
						{#each filteredData as parameter, index (parameter.id)}
							<!-- svelte-ignore a11y-no-noninteractive-tabindex -->
							<!-- svelte-ignore a11y-no-static-element-interactions -->
							<div
								class="overflow-visible showcase-tile relative flex min-w-0 flex-col items-center justify-center rounded-lg bg-brand-white shadow-sm {activeId ===
								parameter.id
									? 'border-2 border-[#3b96f5]'
									: 'border border-brand-border'}"
								class:tile-clickable={clickable}
								style={clickable ? `animation-delay: ${index * 120}ms;` : undefined}
								role={clickable ? 'button' : undefined}
								tabindex={clickable ? 0 : undefined}
								on:click={() => clickable && dispatch('select', { id: parameter.id, tipo: parameter.tipo })}
								on:keydown={(event) => {
									if (clickable && (event.key === 'Enter' || event.key === ' ')) {
										event.preventDefault();
										dispatch('select', { id: parameter.id, tipo: parameter.tipo });
									}
								}}
							>
								{#if removable}
									<button
										type="button"
										class="absolute -right-1.5 -top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full border bg-red-100 p-1 hover:bg-red-200 text-red-500 transition"
										aria-label="Remover parâmetro {parameter.name ?? parameter.code}"
										on:click|stopPropagation={() => dispatch('remove', parameter.id)}
										on:keydown|stopPropagation
									>
										<X class="h-4 w-4" aria-hidden="true" />
									</button>
								{/if}
								{#if parameter.image}
									<img
										src={parameter.image}
										alt={parameter.name ?? parameter.code}
										class="h-full w-full rounded-lg object-contain p-1.5"
									/>
								{:else if childrenWithImage(parameter).length > 0}
									{@const children = childrenWithImage(parameter)}
									<div
										class="grid h-full w-full items-center gap-0.5 rounded-lg p-1.5 {children.length > 4
											? 'grid-cols-3'
											: 'grid-cols-2'}"
										role="img"
										aria-label={parameter.name ?? parameter.code}
									>
										{#each children as child (child.id)}
											<img src={child.image} alt="" class="h-full max-h-full w-full min-h-0 object-contain" />
										{/each}
									</div>
								{:else}
									<span class="break-words px-1.5 text-center text-xs leading-tight text-black"
										>{parameter.name ?? parameter.code}</span
									>
								{/if}
								{#if proposedIds.includes(parameter.id)}
									<ProposedBadge />
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{:else}
				<span class="min-w-0 text-base text-foreground/60 {clickable ? '' : 'truncate'}">
					{emptyText}
				</span>
			{/if}
		</Card.Content>
	</Card.Root>
</div>

<style>
	.showcase-grid {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: clamp(0.375rem, 1.4vw, 0.75rem);
	}

	.showcase-tile {
		aspect-ratio: 1 / 1;
		flex: 0 1 clamp(4.25rem, 16vw, 6.75rem);
		width: clamp(4.25rem, 16vw, 6.75rem);
	}

	.tile-clickable {
		cursor: pointer;
		animation: tileIn 0.3s ease both;
	}

	@keyframes tileIn {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
</style>
