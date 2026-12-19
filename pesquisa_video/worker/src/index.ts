// Worker da pesquisa por vídeo do dicionário de LGP.
//
//   POST /pesquisa   corpo: os pontos da pose (Float32, frames x 75 x 2, por linhas), extraídos no
//                    browser com o MediaPipe Holistic. O vídeo nunca chega aqui.
//                    Devolve todos os gestos, ordenados pela semelhança e pelos parâmetros
//                    propostos pelo voto do top-10, a proposta e o vetor da pesquisa.
//   POST /reordenar  JSON { vetor, parametros: { parâmetro: [valores] }, grupos?: { valor: pai }, w? }:
//                    a lista reordenada com os parâmetros que a pessoa deixou preenchidos.
//
// Não guarda nada: para reordenar, o browser devolve o vetor que recebeu na pesquisa.
import { COLUNAS, corrigidos, PONTOS, preprocessar, propostosComoPedidos, temMaos } from './nucleo';
import { obterMotor, vetorDe, type Bucket } from './modelo';

export interface Env {
	PESQUISA_VIDEO: Bucket;
	/** Origens aceites, separadas por vírgulas; "*" num subdomínio, ex.: https://*.projeto.pages.dev */
	ORIGENS: string;
	/** Peso dos parâmetros na pontuação, contra a semelhança do vídeo (0.3 por omissão). */
	W?: string;
}

const MAX_FRAMES = 900; // 30 s a 30 fps

class ErroPedido extends Error {
	constructor(
		readonly estado: number,
		mensagem: string
	) {
		super(mensagem);
	}
}

function origemAceite(origem: string | null, env: Env) {
	if (!origem) return null;
	for (const padrao of env.ORIGENS.split(',')
		.map((s) => s.trim())
		.filter(Boolean)) {
		const re = new RegExp(
			'^' + padrao.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+') + '$'
		);
		if (re.test(origem)) return origem;
	}
	return null;
}

function cabecalhosCors(origem: string | null): Record<string, string> {
	return origem
		? {
				'Access-Control-Allow-Origin': origem,
				'Access-Control-Allow-Methods': 'POST, OPTIONS',
				'Access-Control-Allow-Headers': 'Content-Type',
				'Access-Control-Max-Age': '86400',
				Vary: 'Origin',
			}
		: { Vary: 'Origin' };
}

function json(corpo: unknown, estado: number, cors: Record<string, string>) {
	return new Response(JSON.stringify(corpo), {
		status: estado,
		headers: { 'Content-Type': 'application/json', ...cors },
	});
}

function pesoW(env: Env, pedido?: unknown) {
	const w = pedido ?? Number(env.W ?? 0.3);
	if (typeof w !== 'number' || !(w >= 0 && w <= 1))
		throw new ErroPedido(422, 'O peso w tem de estar entre 0 e 1.');
	return w;
}

async function pesquisa(req: Request, env: Env) {
	const corpo = await req.arrayBuffer();
	const porFrame = PONTOS * 2 * 4;
	if (!corpo.byteLength || corpo.byteLength % porFrame)
		throw new ErroPedido(400, 'Pontos em formato inválido.');
	if (corpo.byteLength / porFrame > MAX_FRAMES)
		throw new ErroPedido(413, 'O vídeo é demasiado longo.');
	const pontos = new Float32Array(corpo);
	if (!pontos.every(Number.isFinite)) throw new ErroPedido(400, 'Pontos em formato inválido.');
	if (!temMaos(pontos)) {
		throw new ErroPedido(
			422,
			'Não detetámos mãos na gravação. Tente de novo, com as mãos visíveis.'
		);
	}

	const motor = await obterMotor(env.PESQUISA_VIDEO);
	const vetor = await vetorDe(motor, preprocessar(pontos, motor.dic.meta.canais === 4));
	const cos = motor.dic.semelhancas(vetor);
	const w = pesoW(env);
	const propostos = motor.dic.proposta(cos);
	// Os propostos (configuração, localização e movimento) são grupos ou valores sem pai: não
	// precisam de `grupos`.
	return {
		vetor: Array.from(vetor),
		w,
		propostos,
		resultados: motor.dic.lista(cos, propostosComoPedidos(propostos), propostos, {}, w),
	};
}

async function reordenar(req: Request, env: Env) {
	const pedido = (await req.json().catch(() => null)) as {
		vetor?: unknown;
		parametros?: unknown;
		grupos?: unknown;
		w?: unknown;
	} | null;
	const motor = await obterMotor(env.PESQUISA_VIDEO);
	const { vetor, parametros = {}, grupos = {} } = pedido ?? {};
	if (
		!Array.isArray(vetor) ||
		vetor.length !== motor.dic.dim ||
		!vetor.every((v) => typeof v === 'number' && Number.isFinite(v))
	) {
		throw new ErroPedido(422, 'Esta pesquisa já não é válida. Grave novamente.');
	}
	if (typeof parametros !== 'object' || parametros === null || Array.isArray(parametros)) {
		throw new ErroPedido(422, 'Parâmetros inválidos.');
	}
	const pedidos = parametros as Record<string, unknown>;
	// Um valor que nenhum gesto do dicionário tem é aceite: não dá pontos a nenhum gesto.
	for (const [nome, valores] of Object.entries(pedidos)) {
		if (
			!Object.hasOwn(COLUNAS, nome) ||
			!Array.isArray(valores) ||
			valores.length > 100 ||
			!valores.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 64)
		) {
			throw new ErroPedido(422, `Parâmetro inválido: ${nome}`);
		}
	}
	// O pai de cada valor na tabela de parâmetros, para as correspondências aparentadas.
	if (
		typeof grupos !== 'object' ||
		grupos === null ||
		Array.isArray(grupos) ||
		Object.keys(grupos).length > 500 ||
		!Object.entries(grupos).every(
			([k, v]) => k.length <= 64 && typeof v === 'string' && v.length <= 64
		)
	) {
		throw new ErroPedido(422, 'Grupos inválidos.');
	}
	const w = pesoW(env, pedido?.w);
	const cos = motor.dic.semelhancas(vetor as number[]);
	const proposta = motor.dic.proposta(cos);
	const p = pedidos as Record<string, string[]>;
	return {
		w,
		corrigidos: corrigidos(p, proposta),
		resultados: motor.dic.lista(cos, p, proposta, grupos as Record<string, string>, w),
	};
}

export default {
	async fetch(req: Request, env: Env): Promise<Response> {
		const cors = cabecalhosCors(origemAceite(req.headers.get('Origin'), env));
		if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
		const rota = new URL(req.url).pathname;
		if (req.method !== 'POST' || (rota !== '/pesquisa' && rota !== '/reordenar')) {
			return json({ detail: 'Não encontrado.' }, 404, cors);
		}
		try {
			return json(
				rota === '/pesquisa' ? await pesquisa(req, env) : await reordenar(req, env),
				200,
				cors
			);
		} catch (e) {
			if (e instanceof ErroPedido) return json({ detail: e.message }, e.estado, cors);
			// Sem detalhes para fora: nem caminhos nem dados da pesquisa.
			console.error('Erro na pesquisa por vídeo:', e instanceof Error ? e.message : e);
			return json({ detail: 'Não foi possível concluir a pesquisa.' }, 500, cors);
		}
	},
};
