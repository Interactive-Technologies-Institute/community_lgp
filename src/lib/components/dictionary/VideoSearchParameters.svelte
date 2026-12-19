<script lang="ts">
	import type { SupabaseClient } from '@supabase/supabase-js';
	import { onDestroy } from 'svelte';
	import { ChevronDown, ChevronUp, CircleMinus, Loader2, Pencil, Search, X } from 'lucide-svelte';
	import { Button } from '@/components/ui/button';
	import type { Parameter } from '@/types/types';
	import AnnotationTab from './AnnotationTab.svelte';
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
	// Espera curta antes de pesquisar sozinho: vários × seguidos dão um só pedido.
	const AUTO_PESQUISA_MS = 350;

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

	// Sempre os 5 parâmetros, por esta ordem: a Configuração à parte, em grande.
	const GRUPOS = [
		{ legenda: 'Parâmetro principal', principal: true, tipos: [['configuracao', 'Configuração']] },
		{
			legenda: 'Complementares',
			principal: false,
			tipos: [
				['localizacao', 'Localização'],
				['orientacao', 'Orientação'],
				['movimento', 'Movimento'],
				['expressao facial', 'Expressão Facial'],
			],
		},
	];
	const TIPOS = GRUPOS.flatMap((g) => g.tipos.map(([tipo]) => tipo));

	// proposto: o valor do modelo; corrigido: escolhido pela pessoa; vazio: limpo com o ×;
	// nao-reconhecido: o modelo não propôs nada. Só os dois primeiros entram na pesquisa.
	type Estado = 'proposto' | 'corrigido' | 'vazio' | 'nao-reconhecido';

	let selectedParameterIds: number[] = [];
	// Tipos que a pessoa deixou vazios (×). Só contam enquanto o tipo não tiver valor.
	let limpos: string[] = [];
	// Os que o modelo não reconheceu nesta pesquisa vão para o fim do grupo. Fixado ao gravar, para
	// o quadrado não saltar de sítio quando a pessoa lhe escolhe um valor.
	let paraOFim: string[] = [];
	let idAtual: string | null = null;
	let chaveAplicada = '';
	let errorMessage = '';
	let pedidoAtual = 0;
	let controller: AbortController | null = null;
	let open: Record<string, boolean> = {};
	let ultimaChave = '';
	let autoTimer: ReturnType<typeof setTimeout> | undefined;

	// Cada proposta só vale na sua categoria (o mesmo código pode existir noutra).
	$: proposedIds = parameters
		.filter((p) => p.tipo && p.code !== null && $videoSearchProposed[NOMES[p.tipo]] === p.code)
		.map((p) => p.id);
	// O F000 nunca se mostra (como no resto do dicionário), por isso também não entra na pesquisa.
	$: valores = Object.fromEntries(
		TIPOS.map((tipo) => [
			tipo,
			parameters.filter(
				(p) => p.tipo === tipo && p.code !== 'F000' && selectedParameterIds.includes(p.id)
			),
		])
	) as Record<string, Parameter[]>;
	$: estados = Object.fromEntries(
		TIPOS.map((tipo) => [tipo, estadoDe(valores[tipo], limpos.includes(tipo), proposedIds)])
	) as Record<string, Estado>;
	$: idsPedido = TIPOS.flatMap((tipo) => valores[tipo].map((p) => p.id));

	$: if ($videoSearchId !== idAtual) {
		idAtual = $videoSearchId;
		selectedParameterIds = proposedIds;
		limpos = [];
		paraOFim = TIPOS.filter(
			(tipo) =>
				!parameters.some((p) => p.tipo === tipo && p.code !== 'F000' && proposedIds.includes(p.id))
		);
		chaveAplicada = chave(
			parameters.filter((p) => proposedIds.includes(p.id) && p.code !== 'F000').map((p) => p.id)
		);
		errorMessage = '';
	}

	$: chaveAtual = chave(idsPedido);
	$: pendente = chaveAtual !== chaveAplicada;
	// Trocar, escolher ou limpar um parâmetro reordena a lista sozinho; a lupa fica para repetir
	// (por exemplo, depois de um erro). Só dispara quando a seleção muda, nunca em ciclo.
	$: if (chaveAtual !== ultimaChave) {
		ultimaChave = chaveAtual;
		clearTimeout(autoTimer);
		autoTimer = setTimeout(aplicar, AUTO_PESQUISA_MS);
	}

	function estadoDe(doTipo: Parameter[], limpo: boolean, propostos: number[]): Estado {
		if (doTipo.length)
			return doTipo.every((p) => propostos.includes(p.id)) ? 'proposto' : 'corrigido';
		return limpo ? 'vazio' : 'nao-reconhecido';
	}

	function ordenar(tipos: string[][], fim: string[]) {
		return [...tipos].sort(([a], [b]) => Number(fim.includes(a)) - Number(fim.includes(b)));
	}

	function chave(ids: number[]) {
		return [...ids].sort((a, b) => a - b).join(',');
	}

	function childrenWithImage(parameter: Parameter) {
		return parameters.filter((p) => p.parent === parameter.code && p.image);
	}

	function deixarVazio(tipo: string) {
		const ids = valores[tipo].map((p) => p.id);
		selectedParameterIds = selectedParameterIds.filter((id) => !ids.includes(id));
		if (!limpos.includes(tipo)) limpos = [...limpos, tipo];
	}

	function limparTodos() {
		selectedParameterIds = [];
		limpos = [...TIPOS];
	}

	// Ao sair (gravar de novo, outro separador), uma reordenação a meio já não conta.
	onDestroy(() => {
		clearTimeout(autoTimer);
		pedidoAtual++;
		controller?.abort();
		videoSearchReordering.set(false);
	});

	async function aplicar() {
		if (!$videoSearchId || !pendente) return;
		errorMessage = '';

		const chaveEnviada = chave(idsPedido);
		const idEnviado = $videoSearchId;
		// Parâmetros vazios ou não reconhecidos não vão no pedido: o serviço só usa os que recebe.
		const escolhidos: Record<string, string[]> = {};
		const grupos: Record<string, string> = {};
		for (const tipo of TIPOS) {
			for (const p of valores[tipo]) {
				if (!p.code) continue;
				(escolhidos[NOMES[tipo]] ??= []).push(p.code);
				if (p.parent) grupos[p.code] = p.parent;
			}
		}

		controller?.abort();
		controller = new AbortController();
		const pedido = ++pedidoAtual;
		const atual = () => pedido === pedidoAtual && idEnviado === $videoSearchId;
		videoSearchReordering.set(true);
		const minimo = new Promise((resolve) => setTimeout(resolve, MIN_PESQUISA_MS));
		try {
			const { corrigidos, resultados } = await reordenar(
				idEnviado,
				escolhidos,
				grupos,
				controller.signal
			);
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
		<div class="flex min-w-0 flex-[1_1_520px] gap-0">
			<div
				class="param-bar min-w-0 flex-1 rounded-l-lg border border-brand-border bg-brand-white dark:bg-brand-surface"
			>
				{#each GRUPOS as grupo (grupo.legenda)}
					<div class="param-group" class:complementares={!grupo.principal}>
						<span class="param-legend">{grupo.legenda}</span>
						<div class="param-tiles">
							{#each ordenar(grupo.tipos, paraOFim) as [tipo, nome] (tipo)}
								{@const estado = estados[tipo]}
								{@const valor = valores[tipo][0]}
								<div class="tile-wrap">
									<AnnotationTab
										{parameters}
										{proposedIds}
										closeOnPick
										value={tipo}
										displayName={nome}
										replaceId={valor?.id ?? null}
										bind:openTab={open[tipo]}
										bind:selectedParameterIds
									>
										<svelte:fragment slot="trigger" let:builder>
											<button
												{...builder}
												use:builder.action
												type="button"
												class="tile"
												class:principal={grupo.principal}
												class:aberto={open[tipo]}
											>
												<span
													class="tile-art"
													class:art-vazio={estado === 'vazio'}
													class:art-nao={estado === 'nao-reconhecido'}
												>
													{#if valor}
														{#if valor.image}
															<img src={valor.image} alt={valor.name ?? valor.code} />
														{:else if childrenWithImage(valor).length > 0}
															{@const children = childrenWithImage(valor)}
															<span
																class="grid h-full w-full items-center gap-0.5 p-1.5 {children.length >
																4
																	? 'grid-cols-3'
																	: 'grid-cols-2'}"
																role="img"
																aria-label={valor.name ?? valor.code}
															>
																{#each children as child (child.id)}
																	<img src={child.image} alt="" class="child-img" />
																{/each}
															</span>
														{:else}
															<span class="tile-text">{valor.name ?? valor.code}</span>
														{/if}
													{:else if estado === 'vazio'}
														<CircleMinus class="h-7 w-7 text-[#5a6280]" aria-hidden="true" />
													{:else}
														<svg
															class="h-7 w-7 text-[#5a6280]"
															viewBox="0 0 24 24"
															fill="none"
															stroke="currentColor"
															stroke-width="2"
															stroke-linecap="round"
															aria-hidden="true"
														>
															<circle cx="12" cy="12" r="10" stroke-dasharray="3.2 2.6" />
															<path d="M9.4 9.2a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.4-2.6 2.4" />
															<path d="M12 16.6h.01" />
														</svg>
													{/if}
												</span>
												<span class="tile-name">
													<span class="min-w-0 truncate">{nome}</span>
													{#if open[tipo]}
														<ChevronUp class="h-4 w-4 shrink-0" aria-hidden="true" />
													{:else}
														<ChevronDown class="h-4 w-4 shrink-0" aria-hidden="true" />
													{/if}
												</span>
												{#if estado === 'proposto'}
													<span class="tile-status">
														<span aria-hidden="true">✦</span>Proposto
													</span>
												{:else if estado === 'corrigido'}
													<span class="tile-status">
														<Pencil class="h-3 w-3" aria-hidden="true" />Corrigido
													</span>
												{:else if estado === 'vazio'}
													<span class="tile-status status-vazio">Vazio</span>
												{:else}
													<!-- Uma só linha visível, para ficar da mesma altura que os outros. -->
													<span class="tile-status status-nao">
														Não reconhecido<span class="sr-only">, fica fora da pesquisa</span>
													</span>
												{/if}
											</button>
										</svelte:fragment>
									</AnnotationTab>
									{#if estado === 'proposto' || estado === 'corrigido'}
										<button
											type="button"
											class="tile-clear"
											aria-label="Deixar {nome} vazio"
											on:click={() => deixarVazio(tipo)}
										>
											<X class="h-3.5 w-3.5" aria-hidden="true" />
										</button>
									{/if}
								</div>
							{/each}
						</div>
					</div>
				{/each}
			</div>
			{#if idsPedido.length > 0}
				<Button
					variant="outline"
					class="h-auto shrink-0 rounded-none border border-brand-border bg-red-100 p-1 hover:bg-red-200"
					aria-label="Limpar parâmetros"
					on:click={limparTodos}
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

	<p class="param-help">Toque num parâmetro para o corrigir, ou no × para o deixar vazio.</p>
	{#if errorMessage}
		<p class="text-sm text-[#b91c1c]">{errorMessage}</p>
	{/if}
</div>

<style>
	.param-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 20px;
		padding: 16px;
	}

	.param-group {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}

	/* A borda é do grupo (e não um separador à parte) para não ficar solta quando quebra. */
	/* Base de 2 quadrados: abaixo disso, os Complementares passam para baixo da Configuração. */
	.param-group.complementares {
		flex: 1 1 316px;
		border-left: 1px solid #d5deec;
		padding-left: 20px;
	}

	.param-legend {
		font-size: 12px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: #4f5672;
	}

	.param-tiles {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		/* Espaço para o × que sai do canto do quadrado. */
		padding-top: 9px;
		padding-right: 9px;
	}

	.tile-wrap {
		position: relative;
		min-width: 0;
		max-width: 100%;
	}

	.tile {
		width: 148px;
		max-width: 100%;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		border: 1px solid #bcd9fb;
		border-radius: 12px;
		background: #fff;
		text-align: left;
		cursor: pointer;
		transition: box-shadow 0.15s ease;
	}

	.tile:hover {
		box-shadow: 0 1px 4px rgba(20, 20, 40, 0.12);
	}

	.tile.aberto,
	.tile:focus-visible {
		outline: none;
		box-shadow: 0 0 0 3px #3b96f5;
	}

	.tile.principal {
		width: 200px;
		border: 2px solid #2b2399;
	}

	.tile-art {
		height: 96px;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border-radius: 8px;
		background: #f6faff;
	}

	.tile-art img:not(.child-img) {
		width: 84px;
		height: 86px;
		object-fit: contain;
	}

	.child-img {
		width: 100%;
		height: 100%;
		min-height: 0;
		object-fit: contain;
	}

	.tile.principal .tile-art {
		height: 140px;
		background: #eceafc;
	}

	.tile.principal .tile-art img:not(.child-img) {
		width: 124px;
		height: 127px;
	}

	.tile-art.art-vazio,
	.tile.principal .tile-art.art-vazio {
		background: #f3f5f9;
	}

	.tile-art.art-nao,
	.tile.principal .tile-art.art-nao {
		background: #f6f7f9;
		border: 1.5px dashed #c3c8d4;
	}

	.tile-text {
		padding: 0 6px;
		text-align: center;
		font-size: 12px;
		line-height: 1.2;
		color: #000;
	}

	.tile-name {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
		font-size: 12.5px;
		font-weight: 600;
		color: #2b2399;
	}

	.tile.principal .tile-name {
		font-size: 13.5px;
	}

	.tile-status {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: 12px;
		line-height: 1.25;
		color: #3b4160;
	}

	.tile-status.status-vazio {
		color: #4f5672;
	}

	.tile-status.status-nao {
		color: #4f5672;
	}

	.tile-clear {
		position: absolute;
		top: -9px;
		right: -9px;
		z-index: 1;
		width: 26px;
		height: 26px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		border: 1px solid #bcd9fb;
		background: #fff;
		color: #8a1f33;
		box-shadow: 0 1px 3px rgba(20, 20, 40, 0.18);
		cursor: pointer;
	}

	.tile-clear:hover {
		background: #fdf2f4;
	}

	.tile-clear:focus-visible {
		outline: 2px solid #3b96f5;
		outline-offset: 1px;
	}

	.param-help {
		margin: 0;
		font-size: 14px;
		color: #3b4160;
	}
</style>
