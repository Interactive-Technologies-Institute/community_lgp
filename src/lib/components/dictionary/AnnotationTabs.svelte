<script lang="ts">
	import * as Tabs from '$lib/components/ui/tabs';
	import type { Parameter } from '@/types/types';
	import AnnotationTab from './AnnotationTab.svelte';

	export let parameters: Parameter[] = [];
	export let selectedParameterIds: number[] = [];
	export let proposedIds: number[] = [];
	export let open: Record<string, boolean> = {};
	export let replaceId: number | null = null;
	export let closeOnPick = false;
	export let columnsClass = 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5';

	const TABS = [
		{ value: 'configuracao', displayName: 'Configuração' },
		{ value: 'localizacao', displayName: 'Localização' },
		{ value: 'orientacao', displayName: 'Orientação' },
		{ value: 'movimento', displayName: 'Movimento' },
		{ value: 'expressao facial', displayName: 'Expressão Facial' },
	];
</script>

<Tabs.Root value=" " class="flex w-full min-w-0 flex-1">
	<Tabs.List class="grid h-auto w-full min-w-0 flex-1 {columnsClass} gap-2 bg-transparent p-0">
		{#each TABS as tab (tab.value)}
			<AnnotationTab
				{parameters}
				{proposedIds}
				{closeOnPick}
				replaceId={open[tab.value] ? replaceId : null}
				value={tab.value}
				displayName={tab.displayName}
				bind:openTab={open[tab.value]}
				bind:selectedParameterIds
			></AnnotationTab>
		{/each}
	</Tabs.List>
</Tabs.Root>
