// O cálculo da pesquisa por vídeo, sem dependências: pré-processamento, voto e pontuação.
// É a tradução de prototipo_local/pilot.py (preprocess, hand_relative, zscore) e de
// pesquisa_video/referencia.py (propor, pontuar, Motor). Qualquer mudança aqui tem de manter
// test/paridade.ts a passar contra os resultados de referência gerados em Python.

/** Pontos por frame, como no MediaPipe Holistic: corpo 0-32, mão direita 33-53, mão esquerda 54-74. */
export const PONTOS = 75;
export const FRAMES = 64;
export const TOP_VOTO = 10;

// Nós do grafo (49): 7 do corpo, 21 da mão esquerda, 21 da mão direita.
const BODY = [0, 2, 5, 11, 12, 13, 14]; // nariz, olhos, ombros, cotovelos
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const NODES = [...BODY, ...range(54, 75), ...range(33, 54)];
const V = NODES.length; // 49
const LH0 = BODY.length; // pulso esquerdo nos nós
const RH0 = BODY.length + 21; // pulso direito nos nós

/** Os parâmetros que o voto propõe -> coluna votada. */
export const PARAMETROS = { configuracao: 'HG', localizacao: 'LR', movimento: 'M' } as const;
/** Parâmetro -> colunas onde um valor escolhido pode estar, do grupo para o valor fino. */
export const COLUNAS: Record<string, string[]> = {
	configuracao: ['HG', 'H'],
	localizacao: ['LR', 'L'],
	orientacao: ['O'],
	movimento: ['M'],
	expressao: ['E'],
};

/**
 * Pesos de cada parâmetro e notas de cada correspondência: os mesmos da pesquisa só por parâmetros
 * (get_closest_signs, no Supabase), para as duas pesquisas pesarem os parâmetros da mesma forma.
 */
export const PESOS: Record<string, number> = {
	configuracao: 100,
	localizacao: 90,
	movimento: 80,
	orientacao: 70,
	expressao: 60,
};
/** O gesto tem o valor. */
export const NOTA_EXATA = 5;
/** O gesto tem um valor do mesmo grupo (irmão, o próprio grupo ou um valor dentro do grupo). */
export const NOTA_APARENTADA = 3;
/** Um valor escolhido pela pessoa (diferente do proposto) pesa o dobro de um proposto. */
export const REFORCO = 2;

/** Um parâmetro com que se pontua: a nota de cada gesto (0, 3 ou 5) e o seu peso. */
export type Termo = { nota: Float64Array; peso: number };

/** Arredondamento para o par mais próximo nos empates, como o numpy. */
function arredondarPar(v: number) {
	const f = Math.floor(v);
	const d = v - f;
	if (d > 0.5) return f + 1;
	if (d < 0.5) return f;
	return f % 2 === 0 ? f : f + 1;
}

/**
 * (frames, 75, 2) por linhas -> (canais, 64, 49) por linhas, como pilot.preprocess.
 * 1. Corta os frames sem mãos no início e no fim, com uma margem de 5.
 * 2. Normaliza pela posição e pela largura média dos ombros, mantendo a zero os pontos em falta.
 * 3. Reamostra para 64 frames.
 * 4. Com handNorm, acrescenta 2 canais com cada mão no seu próprio referencial.
 */
export function preprocessar(pontos: Float32Array, handNorm = true, margem = 5): Float32Array {
	const F = pontos.length / (PONTOS * 2);
	const p = (f: number, k: number, c: number) => pontos[(f * PONTOS + k) * 2 + c];

	// 1. corte
	let inicio = 0;
	let fim = F;
	let primeiro = -1;
	let ultimo = -1;
	for (let f = 0; f < F; f++) {
		for (let k = 33; k < 75; k++) {
			if (p(f, k, 0) !== 0 || p(f, k, 1) !== 0) {
				if (primeiro < 0) primeiro = f;
				ultimo = f;
				break;
			}
		}
	}
	if (primeiro >= 0) {
		inicio = Math.max(0, primeiro - margem);
		fim = Math.min(F, ultimo + margem + 1);
	}
	const L = fim - inicio;
	const a = new Float64Array(L * PONTOS * 2);
	const presente = new Uint8Array(L * PONTOS);
	for (let f = 0; f < L; f++) {
		for (let k = 0; k < PONTOS; k++) {
			const x = p(inicio + f, k, 0);
			const y = p(inicio + f, k, 1);
			a[(f * PONTOS + k) * 2] = x;
			a[(f * PONTOS + k) * 2 + 1] = y;
			presente[f * PONTOS + k] = x !== 0 || y !== 0 ? 1 : 0;
		}
	}

	// 2. normalização pelos ombros (11 e 12)
	let n = 0;
	let cx = 0;
	let cy = 0;
	let escala = 0;
	for (let f = 0; f < L; f++) {
		if (!presente[f * PONTOS + 11] || !presente[f * PONTOS + 12]) continue;
		const i11 = (f * PONTOS + 11) * 2;
		const i12 = (f * PONTOS + 12) * 2;
		cx += (a[i11] + a[i12]) / 2;
		cy += (a[i11 + 1] + a[i12 + 1]) / 2;
		escala += Math.hypot(a[i11] - a[i12], a[i11 + 1] - a[i12 + 1]);
		n++;
	}
	if (n > 0) {
		cx /= n;
		cy /= n;
		const s = Math.max(escala / n, 1e-6);
		for (let i = 0; i < L * PONTOS; i++) {
			a[i * 2] = presente[i] ? (a[i * 2] - cx) / s : 0;
			a[i * 2 + 1] = presente[i] ? (a[i * 2 + 1] - cy) / s : 0;
		}
	}

	// 3. reamostragem: np.linspace(0, L - 1, 64).round()
	const passo = (L - 1) / (FRAMES - 1);
	const idx = Array.from({ length: FRAMES }, (_, t) =>
		arredondarPar(t === FRAMES - 1 ? L - 1 : t * passo)
	);
	// x: (64, 49, 2)
	const x = new Float64Array(FRAMES * V * 2);
	for (let t = 0; t < FRAMES; t++) {
		for (let v = 0; v < V; v++) {
			const o = (idx[t] * PONTOS + NODES[v]) * 2;
			x[(t * V + v) * 2] = a[o];
			x[(t * V + v) * 2 + 1] = a[o + 1];
		}
	}

	// 4. mãos no seu próprio referencial (pilot.hand_relative)
	const canais = handNorm ? 4 : 2;
	const rel = new Float64Array(FRAMES * V * 2);
	if (handNorm) {
		for (const base of [LH0, RH0]) {
			const visto = new Uint8Array(FRAMES);
			let tamanho = 0;
			let vistos = 0;
			for (let t = 0; t < FRAMES; t++) {
				for (let j = 0; j < 21 && !visto[t]; j++) {
					const o = (t * V + base + j) * 2;
					if (x[o] !== 0 || x[o + 1] !== 0) visto[t] = 1;
				}
				if (!visto[t]) continue;
				const o0 = (t * V + base) * 2;
				const o9 = (t * V + base + 9) * 2;
				tamanho += Math.hypot(x[o9] - x[o0], x[o9 + 1] - x[o0 + 1]);
				vistos++;
			}
			if (!vistos) continue;
			const s = Math.max(tamanho / vistos, 1e-6);
			for (let t = 0; t < FRAMES; t++) {
				if (!visto[t]) continue;
				const o0 = (t * V + base) * 2;
				for (let j = 0; j < 21; j++) {
					const o = (t * V + base + j) * 2;
					rel[o] = (x[o] - x[o0]) / s;
					rel[o + 1] = (x[o + 1] - x[o0 + 1]) / s;
				}
			}
		}
	}

	// (64, 49, canais) -> (canais, 64, 49)
	const out = new Float32Array(canais * FRAMES * V);
	for (let t = 0; t < FRAMES; t++) {
		for (let v = 0; v < V; v++) {
			const o = (t * V + v) * 2;
			out[0 * FRAMES * V + t * V + v] = x[o];
			out[1 * FRAMES * V + t * V + v] = x[o + 1];
			if (handNorm) {
				out[2 * FRAMES * V + t * V + v] = rel[o];
				out[3 * FRAMES * V + t * V + v] = rel[o + 1];
			}
		}
	}
	return out;
}

/** Há pelo menos uma mão em algum frame? */
export function temMaos(pontos: Float32Array) {
	const F = pontos.length / (PONTOS * 2);
	for (let f = 0; f < F; f++) {
		for (let k = 33 * 2; k < 75 * 2; k++) if (pontos[f * PONTOS * 2 + k] !== 0) return true;
	}
	return false;
}

export type Gesto = { id: number; name: string; video: string } & Record<string, unknown>;
export type Meta = {
	dim: number;
	frames: number;
	canais: number;
	colunas: string[];
	gestos: Gesto[];
};
export type Resultado = {
	id: number;
	name: string;
	video: string;
	semelhanca: number;
	pontuacao: number;
};

/** O dicionário: vetores, anotações e as máscaras de cada valor, calculadas uma vez. */
export class Dicionario {
	readonly n: number;
	readonly dim: number;
	readonly gestos: Gesto[];
	/** coluna -> anotações de cada gesto, ordenadas (como o sorted do Python) */
	readonly conjuntos: Record<string, string[][]>;
	/** coluna -> valor -> 1 se o gesto tem o valor */
	readonly mascaras: Record<string, Map<string, Uint8Array>>;

	constructor(
		readonly meta: Meta,
		readonly vetores: Float32Array
	) {
		this.n = meta.gestos.length;
		this.dim = meta.dim;
		this.gestos = meta.gestos;
		if (vetores.length !== this.n * this.dim)
			throw new Error('dicionario.bin não bate com dicionario.json');
		this.conjuntos = {};
		this.mascaras = {};
		for (const col of new Set(Object.values(COLUNAS).flat())) {
			const conj = meta.gestos.map((g) => [...new Set(g[col] as string[])].sort());
			this.conjuntos[col] = conj;
			const m = new Map<string, Uint8Array>();
			conj.forEach((valores, gi) => {
				for (const v of valores) {
					if (!m.has(v)) m.set(v, new Uint8Array(this.n));
					m.get(v)![gi] = 1;
				}
			});
			this.mascaras[col] = m;
		}
	}

	/** Cosseno com cada gesto (os vetores já vêm normalizados). */
	semelhancas(vetor: ArrayLike<number>): Float64Array {
		const cos = new Float64Array(this.n);
		for (let g = 0; g < this.n; g++) {
			let s = 0;
			const o = g * this.dim;
			for (let d = 0; d < this.dim; d++) s += this.vetores[o + d] * vetor[d];
			cos[g] = s;
		}
		return cos;
	}

	/** Voto dos `top` primeiros, com peso 1/posição; nos empates ganha o valor que chegou primeiro. */
	propor(cos: Float64Array, coluna: string, top = TOP_VOTO): string | null {
		const votos = new Map<string, number>();
		for (const [rank, g] of ordenar(cos).slice(0, top).entries()) {
			for (const v of this.conjuntos[coluna][g]) votos.set(v, (votos.get(v) ?? 0) + 1 / (rank + 1));
		}
		let melhor: string | null = null;
		let max = -Infinity;
		for (const [v, n] of votos) {
			if (n > max) {
				max = n;
				melhor = v;
			}
		}
		return melhor;
	}

	proposta(cos: Float64Array): Record<string, string | null> {
		return Object.fromEntries(
			Object.entries(PARAMETROS).map(([nome, col]) => [nome, this.propor(cos, col)])
		);
	}

	/**
	 * Nota de cada gesto para um valor: 5 se o tem; 3 se tem algum valor do mesmo grupo; 0 se não.
	 * Só a configuração (HG/H) e a localização (LR/L) têm grupos. `grupo` é o pai do valor na tabela
	 * de parâmetros (vem do browser); sem pai, o grupo é o próprio valor. Como a coluna do grupo
	 * guarda, para cada gesto, o pai de cada valor fino (ou o próprio, se não tiver pai), isto dá o
	 * mesmo que o get_closest_signs: irmãos, o pai e os filhos contam como aparentados.
	 */
	nota(nome: string, valor: string, grupo?: string): Float64Array {
		const cols = COLUNAS[nome];
		const exata = this.mascaras[cols[cols.length - 1]].get(valor);
		const aparentada = cols.length > 1 ? this.mascaras[cols[0]].get(grupo || valor) : undefined;
		const out = new Float64Array(this.n);
		for (let g = 0; g < this.n; g++) {
			out[g] = exata?.[g] ? NOTA_EXATA : aparentada?.[g] ? NOTA_APARENTADA : 0;
		}
		return out;
	}

	/** Um termo por valor pedido; os que não são o proposto pesam REFORCO vezes mais. */
	termos(
		pedidos: Record<string, string[]>,
		proposta: Record<string, string | null>,
		grupos: Record<string, string> = {}
	): Termo[] {
		const out: Termo[] = [];
		for (const [nome, valores] of Object.entries(pedidos)) {
			for (const v of [...new Set(valores)].sort()) {
				const peso = PESOS[nome] * (v === proposta[nome] ? 1 : REFORCO);
				out.push({ nota: this.nota(nome, v, grupos[v]), peso });
			}
		}
		return out;
	}

	lista(
		cos: Float64Array,
		pedidos: Record<string, string[]>,
		proposta: Record<string, string | null>,
		grupos: Record<string, string>,
		w: number
	): Resultado[] {
		const pont = pontuar(cos, this.termos(pedidos, proposta, grupos), w);
		return ordenar(pont).map((g) => ({
			id: this.gestos[g].id,
			name: this.gestos[g].name,
			video: this.gestos[g].video,
			semelhanca: arred4(cos[g]),
			pontuacao: arred4(pont[g]),
		}));
	}
}

/** Os valores propostos, no formato de um pedido (os parâmetros sem proposta ficam de fora). */
export function propostosComoPedidos(proposta: Record<string, string | null>) {
	const out: Record<string, string[]> = {};
	for (const [nome, v] of Object.entries(proposta)) if (v) out[nome] = [v];
	return out;
}

/** Os parâmetros mudados ou preenchidos: deixar só o valor proposto não é uma correção. */
export function corrigidos(
	pedidos: Record<string, string[]>,
	proposta: Record<string, string | null>
): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const [nome, valores] of Object.entries(pedidos)) {
		const unicos = [...new Set(valores)].sort();
		if (!unicos.length) continue;
		if (unicos.length === 1 && unicos[0] === proposta[nome]) continue;
		out[nome] = unicos;
	}
	return out;
}

/**
 * (1 - w) * z(semelhança) + w * fração dos parâmetros: a soma de peso x nota, a dividir pelo
 * máximo possível (todos com nota 5), entre 0 e 1. Sem parâmetros, a fração é 0.
 */
export function pontuar(cos: Float64Array, termos: Termo[], w: number): Float64Array {
	const n = cos.length;
	let media = 0;
	for (let i = 0; i < n; i++) media += cos[i];
	media /= n;
	let variancia = 0;
	for (let i = 0; i < n; i++) variancia += (cos[i] - media) ** 2;
	const dp = Math.sqrt(variancia / n) + 1e-8;
	let maximo = 0;
	for (const t of termos) maximo += t.peso * NOTA_EXATA;
	const out = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		let soma = 0;
		for (const t of termos) soma += t.peso * t.nota[i];
		out[i] = (1 - w) * ((cos[i] - media) / dp) + w * (maximo > 0 ? soma / maximo : 0);
	}
	return out;
}

/** Índices do maior para o menor, estável nos empates (como np.argsort(-x, kind="stable")). */
function ordenar(x: Float64Array): number[] {
	return Array.from(x.keys()).sort((i, j) => x[j] - x[i] || i - j);
}

const arred4 = (v: number) => Math.round(v * 1e4) / 1e4;
