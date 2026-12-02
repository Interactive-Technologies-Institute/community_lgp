// Estado partilhado entre VideoSearch.svelte (gravação e pesquisa), VideoSearchParameters.svelte
// (barra dos parâmetros) e DictionaryView.svelte (lista de resultados).
import { writable } from 'svelte/store';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Sign } from '@/types/types';
import { resultadosParaCartoes, type Resultado } from './video-search-api';

export type VideoSearchStage = 'idle' | 'processing' | 'results';

export const videoSearchStage = writable<VideoSearchStage>('idle');
export const videoSearchId = writable<string | null>(null);
export const videoSearchProposed = writable<Record<string, string | null>>({});
// A ordem completa de todos os gestos, e os cartões só da página visível.
export const videoSearchRanking = writable<Resultado[]>([]);
export const videoSearchPage = writable(1);
export const videoSearchResults = writable<Sign[]>([]);
export const videoSearchCorrected = writable(false);
// A lupa foi carregada e a lista está a ser reordenada.
export const videoSearchReordering = writable(false);

// O mesmo número de gestos por página que as outras pesquisas.
export const VIDEO_SEARCH_PER_PAGE = 9;

let pedidoPagina = 0;

export async function showVideoSearchPage(
	supabase: SupabaseClient,
	ranking: Resultado[],
	page: number
) {
	const pedido = ++pedidoPagina;
	const inicio = (page - 1) * VIDEO_SEARCH_PER_PAGE;
	const signs = await resultadosParaCartoes(
		supabase,
		ranking.slice(inicio, inicio + VIDEO_SEARCH_PER_PAGE)
	);
	// Se a pessoa mudar outra vez de página antes da resposta, só conta o pedido mais recente.
	if (pedido !== pedidoPagina) return;
	videoSearchRanking.set(ranking);
	videoSearchPage.set(page);
	videoSearchResults.set(signs);
}

export function clearVideoSearch() {
	pedidoPagina++;
	videoSearchRanking.set([]);
	videoSearchPage.set(1);
	videoSearchCorrected.set(false);
	videoSearchReordering.set(false);
	videoSearchId.set(null);
	videoSearchProposed.set({});
	videoSearchResults.set([]);
}
