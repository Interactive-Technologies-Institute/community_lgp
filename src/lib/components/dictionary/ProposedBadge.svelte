<script lang="ts">
	import { Sparkles } from 'lucide-svelte';
</script>

<!-- No azul escuro da marca (o da barra de topo). -->
<span
	class="pointer-events-none absolute left-1 top-1 z-10 flex items-center justify-center"
	role="img"
	aria-label="Proposto a partir do vídeo"
>
	<Sparkles class="h-4 w-4 fill-brand-dark text-brand-dark" aria-hidden="true" />
</span>
