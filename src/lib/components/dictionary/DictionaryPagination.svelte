<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { ChevronLeft, ChevronRight } from 'lucide-svelte';
	import * as Pagination from '$lib/components/ui/pagination';
	import Button from '../ui/button/button.svelte';

	export let count: number;
	export let perPage: number;
	export let currentPageNumber: number;
	export let totalPages: number;

	const dispatch = createEventDispatcher<{ change: number }>();

	$: compactPages = getCompactPages(currentPageNumber, totalPages);

	function goToPage(targetPage: number) {
		if (targetPage < 1 || targetPage > totalPages || targetPage === currentPageNumber) return;
		dispatch('change', targetPage);
	}

	function goToPreviousPage() {
		goToPage(currentPageNumber - 1);
	}

	function goToNextPage() {
		goToPage(currentPageNumber + 1);
	}

	function getCompactPages(currentPage: number, pageCount: number) {
		if (pageCount <= 4) {
			return Array.from({ length: pageCount }, (_, index) => index + 1);
		}

		if (currentPage <= 2) {
			return [1, 2, 'ellipsis-end', pageCount];
		}

		if (currentPage >= pageCount - 1) {
			return [1, 'ellipsis-start', pageCount - 1, pageCount];
		}

		return [1, 'ellipsis-start', currentPage, 'ellipsis-end', pageCount];
	}
</script>

<Pagination.Root {count} {perPage} page={currentPageNumber} let:pages>
	<Pagination.Content class="flex items-center justify-center gap-1 sm:hidden">
		<Pagination.Item>
			<Pagination.PrevButton
				class="h-9 w-9 p-0"
				aria-label="Página anterior"
				on:click={goToPreviousPage}
				disabled={currentPageNumber === 1}
			>
				<ChevronLeft class="h-4 w-4" aria-hidden="true" />
			</Pagination.PrevButton>
		</Pagination.Item>

		{#each compactPages as compactPage, index (`${compactPage}-${index}`)}
			<Pagination.Item>
				{#if typeof compactPage === 'number'}
					<Button
						variant={currentPageNumber === compactPage ? 'outline' : 'ghost'}
						size="icon"
						class={currentPageNumber === compactPage
							? 'h-9 w-9 border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground'
							: 'h-9 w-9'}
						aria-label="Ir para a página {compactPage}"
						aria-current={currentPageNumber === compactPage ? 'page' : undefined}
						on:click={() => goToPage(compactPage)}
					>
						{compactPage}
					</Button>
				{:else}
					<Pagination.Ellipsis class="h-9 w-9" />
				{/if}
			</Pagination.Item>
		{/each}

		<Pagination.Item>
			<Pagination.NextButton
				class="h-9 w-9 p-0"
				aria-label="Página seguinte"
				on:click={goToNextPage}
				disabled={currentPageNumber === totalPages}
			>
				<ChevronRight class="h-4 w-4" aria-hidden="true" />
			</Pagination.NextButton>
		</Pagination.Item>
	</Pagination.Content>

	<Pagination.Content class="hidden items-center justify-center gap-2 sm:flex">
		<Pagination.Item>
			<Pagination.PrevButton on:click={goToPreviousPage} disabled={currentPageNumber === 1}>
				Anterior
			</Pagination.PrevButton>
		</Pagination.Item>

		{#each pages as page (page.key)}
			{#if page.type === 'ellipsis'}
				<Pagination.Item>
					<Pagination.Ellipsis />
				</Pagination.Item>
			{:else}
				<Pagination.Item>
					<Pagination.Link
						{page}
						isActive={currentPageNumber == page.value}
						class={`${currentPageNumber === page.value ? ' rounded-lg border-primary bg-primary px-3 py-5' : ''}`}
						on:click={() => goToPage(page.value)}
					>
						{page.value}
					</Pagination.Link>
				</Pagination.Item>
			{/if}
		{/each}

		<Pagination.Item>
			<Pagination.NextButton on:click={goToNextPage} disabled={currentPageNumber === totalPages}>
				Próximo
			</Pagination.NextButton>
		</Pagination.Item>
	</Pagination.Content>
</Pagination.Root>
