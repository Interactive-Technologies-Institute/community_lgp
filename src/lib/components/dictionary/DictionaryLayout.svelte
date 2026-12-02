<script lang="ts">
	import type { Parameter, Sign, Theme } from '@/types/types';
	import { queryParam } from 'sveltekit-search-params';
	import { arrayQueryParam, stringQueryParam } from '@/utils';
	import DictionaryView from '@/components/dictionary/DictionaryView.svelte';
	import DictionaryPagination from './DictionaryPagination.svelte';
	import { browser } from '$app/environment';
	import { afterNavigate, goto } from '$app/navigation';
	import { navigating } from '$app/stores';
	import SearchBar from './SearchBar.svelte';
	export let data;
	let signs: Sign[] = [];
	let selectedTab = 'gesto';

	afterNavigate(() => {
		signs = data?.signs ?? [];
	});
	
	let parameters: Parameter[] = data.parameters;
	let themes: Theme[] = data.themes;
	let errorMessage = '';

	let totalPages = data.totalPages ?? 1;
	let perPage = data.perPage ?? 9;
	let countSign = data.countSign ?? 0;

	const search = queryParam('s', stringQueryParam(), {
		debounceHistory: 250,
	});
	const theme = queryParam('theme', arrayQueryParam());
	const district = queryParam('district', arrayQueryParam());
	const annotation = queryParam('annotation', arrayQueryParam());

	$: isFiltering =
		($search ?? '').trim().length > 0 ||
		($theme ?? []).length > 0 ||
		($district ?? []).length > 0 ||
		($annotation ?? []).length > 0;
	$: isSearching = $navigating !== null;
	$: $search = data.search || $search;
	$: $annotation = data.annotation || $annotation;
	$: totalPages = data.totalPages ?? Math.ceil(countSign / perPage);
	$: perPage = data.perPage ?? 9;
	$: countSign = data.countSign ?? 0;
	$: currentPageNumber = Math.min(
		Math.max(parseInt(data?.page ?? '') || 1, 1),
		Math.max(totalPages, 1)
	);

	function buildUrlWithUpdatedPage(page: number): string {
		if (!browser) return '#'; // SSR-safe fallback
		const url = new URL(window.location.href);
		url.searchParams.set('page', String(page));
		return `${url.pathname}?${url.searchParams.toString()}`;
	}

	function goToPage(targetPage: number) {
		if (targetPage < 1 || targetPage > totalPages || targetPage === currentPageNumber) return;
		goto(buildUrlWithUpdatedPage(targetPage));
	}
</script>

<div>
	<div
		class="container mx-auto flex flex-auto flex-col items-start justify-start overflow-x-auto pb-5"
	>
		<SearchBar
			{data}
			{signs}
			{parameters}
			bind:selectedTab
		/>
	</div>
	<div>
		{#if errorMessage}
			<p class="error">{errorMessage}</p>
		{/if}
		<div class="pb-4">
			<DictionaryView
				{data}
				{signs}
				{themes}
				{parameters}
				{isFiltering}
				{isSearching}
				{selectedTab}
			/>
		</div>
		{#if selectedTab !== 'video' && isFiltering && !isSearching && countSign > 0}
			<div class="flex items-start justify-start pb-5">
				<DictionaryPagination
					count={countSign}
					{perPage}
					{currentPageNumber}
					{totalPages}
					on:change={(event) => goToPage(event.detail)}
				/>
			</div>
		{/if}
	</div>
</div>
