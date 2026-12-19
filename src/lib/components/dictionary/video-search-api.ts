// Ligação ao Worker da pesquisa por vídeo (pesquisa_video/worker). O vídeo nunca sai do dispositivo:
// só os pontos da pose, extraídos em video-search-pose.ts. Do Supabase só se leem os dados dos cartões.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Sign } from '@/types/types';

// Definido no Cloudflare Pages. Em desenvolvimento, por omissão, o Worker local (npm run dev em
// pesquisa_video/worker); num build publicado sem a variável, a pesquisa dá erro em vez de enviar
// os pontos para o localhost de quem visita.
const SERVICO: string =
	import.meta.env.VITE_PESQUISA_VIDEO_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '');

export type Resultado = { id: number; name: string; video: string };

export class VideoSearchError extends Error {}

async function pedir(rota: string, init: RequestInit) {
	if (!SERVICO) {
		console.error('VITE_PESQUISA_VIDEO_URL não está definido neste build.');
		throw new VideoSearchError('A pesquisa por vídeo não está disponível de momento.');
	}
	let resposta: Response;
	try {
		resposta = await fetch(`${SERVICO}${rota}`, init);
	} catch (err) {
		if (err instanceof DOMException && err.name === 'AbortError') throw err;
		throw new VideoSearchError(
			'O serviço de pesquisa não está a responder. Verifique a ligação e tente de novo.'
		);
	}
	const corpo = await resposta.json().catch(() => null);
	if (!resposta.ok) {
		const detalhe =
			typeof corpo?.detail === 'string' ? corpo.detail : 'Não foi possível concluir a pesquisa.';
		throw new VideoSearchError(detalhe);
	}
	return corpo;
}

// O Worker não guarda nada: para reordenar, devolvemos-lhe o vetor que ele calculou na pesquisa.
const vetores = new Map<string, number[]>();

/** Pesquisa a partir dos pontos da pose (frames x 75 x 2, por linhas). */
export async function pesquisar(pontos: Float32Array, signal?: AbortSignal) {
	const corpo = await pedir('/pesquisa', {
		method: 'POST',
		headers: { 'Content-Type': 'application/octet-stream' },
		body: new Uint8Array(pontos.buffer, pontos.byteOffset, pontos.byteLength),
		signal,
	});
	const id = crypto.randomUUID();
	vetores.clear(); // só a pesquisa mais recente pode ser reordenada
	vetores.set(id, corpo.vetor as number[]);
	return {
		id,
		propostos: corpo.propostos as Record<string, string | null>,
		resultados: corpo.resultados as Resultado[],
	};
}

/**
 * `parametros`: os valores que ficaram preenchidos, por parâmetro. `grupos`: o pai de cada valor na
 * tabela de parâmetros, para o serviço dar nota aos valores do mesmo grupo (como a pesquisa por
 * parâmetros).
 */
export async function reordenar(
	id: string,
	parametros: Record<string, string[]>,
	grupos: Record<string, string>,
	signal?: AbortSignal
) {
	const vetor = vetores.get(id);
	if (!vetor) throw new VideoSearchError('Esta pesquisa já não é válida. Grave novamente.');
	const corpo = await pedir('/reordenar', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ vetor, parametros, grupos }),
		signal,
	});
	return {
		corrigidos: corpo.corrigidos as Record<string, string[]>,
		resultados: corpo.resultados as Resultado[],
	};
}

const cartoes = new Map<number, Sign>();

// Só leitura: este é o único acesso da pesquisa por vídeo ao Supabase e é um select.
export async function resultadosParaCartoes(supabase: SupabaseClient, resultados: Resultado[]) {
	const emFalta = resultados.filter((r) => !cartoes.has(r.id)).map((r) => r.id);
	if (emFalta.length) {
		const { data, error } = await supabase.from('signs').select('*').in('id', emFalta);
		if (error) console.error('Falha a ler os dados dos cartões', error.message);
		for (const sign of (data ?? []) as Sign[]) cartoes.set(sign.id, sign);
	}
	// Um gesto que não se consiga ler continua na lista, com o nome e o vídeo do dicionário.
	return resultados.map(
		(r) =>
			cartoes.get(r.id) ??
			({ id: r.id, name: r.name, video: r.video, theme: [] } as unknown as Sign)
	);
}
