<script lang="ts">
	import type { SupabaseClient } from '@supabase/supabase-js';
	import { onDestroy } from 'svelte';
	import { Loader2, Search, Sparkles, X } from 'lucide-svelte';
	import { Button } from '@/components/ui/button';
	import type { Parameter } from '@/types/types';
	import AnnotationShowcase from './AnnotationShowcase.svelte';
	import AnnotationTabs from './AnnotationTabs.svelte';
	import { reordenar, VideoSearchError } from './video-search-api';
	import {
		showVideoSearchPage,
		videoSearchCorrected,
		videoSearchId,
		videoSearchProposed,
		videoSearchReordering,
	} from './video-search-state';

	// Tempo mínimo do "A pesquisar gestos…": com uma resposta rápida, a lista piscava sem se ver.
	const MIN_PESQUISA_MS = 500;

	export let supabase: SupabaseClient;
	export let parameters: Parameter[];

	// Tipo em `parameters` -> nome do parâmetro no serviço.
	const NOMES: Record<string, string> = {
		configuracao: 'configuracao',
		localizacao: 'localizacao',
		orientacao: 'orientacao',
		movimento: 'movimento',
		'expressao facial': 'expressao',
	};

	let selectedParameterIds: number[] = [];
	let idAtual: string | null = null;
	let chaveAplicada = '';
	let errorMessage = '';
	let pedidoAtual = 0;
	let controller: AbortController | null = null;
	let open: Record<string, boolean> = {};
	let activeTile: number | null = null;
	let activeTipo: string | null = null;

	// Cada proposta só vale na sua categoria (o mesmo código pode existir noutra).
	$: proposedIds = parameters
		.filter((p) => p.tipo && p.code !== null && $videoSearchProposed[NOMES[p.tipo]] === p.code)
		.map((p) => p.id);
	$: selectedParameters = parameters.filter((p) => selectedParameterIds.includes(p.id));

	$: if ($videoSearchId !== idAtual) {
		idAtual = $videoSearchId;
		selectedParameterIds = proposedIds;
		chaveAplicada = chave(proposedIds);
		errorMessage = '';
	}

	// O que se vê na barra só ordena a lista depois de carregar na lupa.
	$: pendente = chave(selectedParameterIds) !== chaveAplicada;
	// O tile clicado só é substituído a partir do menu da sua categoria.
	$: if (Object.entries(open).some(([tipo, aberto]) => aberto && tipo !== activeTipo)) {
		activeTile = null;
		activeTipo = null;
	}
	$: if (!Object.values(open).some(Boolean)) {
		activeTile = null;
		activeTipo = null;
	}

	function chave(ids: number[]) {
		return [...ids].sort((a, b) => a - b).join(',');
	}

	// Clicar num tile abre o menu da categoria, e o valor escolhido substitui o desse tile.
	function abrirTile(id: number, tipo: string | null) {
		if (!tipo) return;
		activeTile = id;
		activeTipo = tipo;
		open = { [tipo]: true };
	}

	// Ao sair (gravar de novo, outro separador), uma reordenação a meio já não conta.
	onDestroy(() => {
		pedidoAtual++;
		controller?.abort();
		videoSearchReordering.set(false);
	});

	async function aplicar() {
		if (!$videoSearchId || !pendente) return;
		errorMessage = '';

		const chaveEnviada = chave(selectedParameterIds);
		const idEnviado = $videoSearchId;
		const escolhidos: Record<string, string[]> = {};
		for (const p of selectedParameters) {
			if (p.tipo && p.code) (escolhidos[NOMES[p.tipo]] ??= []).push(p.code);
		}

		controller?.abort();
		controller = new AbortController();
		const pedido = ++pedidoAtual;
		const atual = () => pedido === pedidoAtual && idEnviado === $videoSearchId;
		videoSearchReordering.set(true);
		const minimo = new Promise((resolve) => setTimeout(resolve, MIN_PESQUISA_MS));
		try {
			const { corrigidos, resultados } = await reordenar(idEnviado, escolhidos, controller.signal);
			// Só se ainda for o último pedido e a mesma pesquisa (pode ter-se gravado de novo).
			if (!atual()) return;
			await Promise.all([showVideoSearchPage(supabase, resultados, 1), minimo]);
			if (!atual()) return;
			videoSearchCorrected.set(Object.keys(corrigidos).length > 0);
			chaveAplicada = chaveEnviada;
		} catch (err) {
			if (err instanceof VideoSearchError) errorMessage = err.message;
			else if (!(err instanceof DOMException && err.name === 'AbortError')) throw err;
		} finally {
			if (pedido === pedidoAtual) videoSearchReordering.set(false);
		}
	}
</script>

<div class="flex w-full min-w-0 flex-col gap-3">
	<div class="flex flex-wrap gap-3">
		<slot />
		<div class="flex min-h-[150px] min-w-0 flex-[1_1_520px] gap-0">
			<AnnotationShowcase
				data={selectedParameters}
				allParameters={parameters}
				removable
				clickable
				activeId={activeTile}
				{proposedIds}
				emptyText="Sem parâmetros. Acrescente abaixo ou grave novamente."
				on:remove={(event) => {
					selectedParameterIds = selectedParameterIds.filter((id) => id !== event.detail);
				}}
				on:select={(event) => abrirTile(event.detail.id, event.detail.tipo)}
			/>
			{#if selectedParameterIds.length > 0}
				<Button
					variant="outline"
					class="h-auto shrink-0 rounded-none border border-brand-border bg-red-100 p-1 hover:bg-red-200"
					aria-label="Limpar parâmetros"
					on:click={() => (selectedParameterIds = [])}
				>
					<X class="h-5 w-5 text-red-500" />
				</Button>
			{/if}
			<div class="flex shrink-0 justify-end">
				<Button
					class="relative z-10 h-auto rounded-l-none rounded-r-lg bg-brand-blue text-brand-white {pendente
						? 'shadow-[0_0_0_4px_#bcd8f7]'
						: ''}"
					aria-label="Atualizar resultados"
					aria-busy={$videoSearchReordering}
					on:click={aplicar}
				>
					{#if $videoSearchReordering}
						<Loader2 class="animate-spin" aria-hidden="true" />
					{:else}
						<Search />
					{/if}
					{#if pendente && !$videoSearchReordering}
						<span
							class="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#fde047]"
							aria-hidden="true"
						></span>
					{/if}
				</Button>
			</div>
		</div>
	</div>

	<p class="flex items-center gap-2 text-sm text-[#4b5563]">
		<Sparkles class="h-4 w-4 shrink-0 fill-brand-dark text-brand-dark" aria-hidden="true" />
		Propostos a partir do vídeo. Toque num parâmetro para o corrigir.
	</p>
	{#if errorMessage}
		<p class="text-sm text-[#b91c1c]">{errorMessage}</p>
	{/if}

	<AnnotationTabs
		{parameters}
		{proposedIds}
		replaceId={activeTile}
		closeOnPick
		columnsClass="grid-cols-[repeat(auto-fit,minmax(150px,1fr))]"
		bind:open
		bind:selectedParameterIds
	/>
</div>
