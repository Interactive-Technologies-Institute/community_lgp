// Confirma que o Worker calcula o mesmo que a referência em Python.
// Antes: ~/.venv-pose/bin/python pesquisa_video/exportar_modelo.py
//        ~/.venv-pose/bin/python pesquisa_video/gerar_referencia.py
// Depois: npm test (na pasta pesquisa_video/worker)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web';
import {
	corrigidos,
	Dicionario,
	pontuar,
	preprocessar,
	propostosComoPedidos,
	type Meta,
} from '../src/nucleo.ts';

const ASSETS = new URL('../../assets/', import.meta.url);
const ler = (f: string) => readFileSync(new URL(f, ASSETS));

type Lista = {
	parametros: Record<string, string[]>;
	grupos: Record<string, string>;
	corrigidos: Record<string, string[]>;
	ids: number[];
	pontuacao: number[];
};
type Caso = {
	id: number;
	pontos: number[];
	vetor: number[];
	x?: number[];
	propostos: Record<string, string | null>;
	listas: Lista[];
};

let falhas = 0;
function teste(nome: string, fn: () => void | Promise<void>) {
	return Promise.resolve()
		.then(fn)
		.then(
			() => console.log(`ok   ${nome}`),
			(e) => {
				falhas++;
				console.log(`FALHA ${nome}\n     ${e.message.split('\n').join('\n     ')}`);
			}
		);
}
const maxDif = (a: ArrayLike<number>, b: ArrayLike<number>) => {
	assert.equal(a.length, b.length, 'tamanhos diferentes');
	let m = 0;
	for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
	return m;
};

// ------------------------------------------------------------ lógica, com valores calculados à mão
function dicionarioDeBrincar(colunas: Record<string, string[][]>, n: number) {
	const gestos = Array.from({ length: n }, (_, i) => ({
		id: i,
		name: `g${i}`,
		video: '',
		...Object.fromEntries(
			['HG', 'H', 'LR', 'L', 'M', 'O', 'E'].map((c) => [c, colunas[c]?.[i] ?? []])
		),
	}));
	const meta: Meta = { dim: 1, frames: 64, canais: 4, colunas: [], gestos };
	return new Dicionario(meta, new Float32Array(n));
}

await teste('voto: peso 1/posição', () => {
	const d = dicionarioDeBrincar({ HG: [['a'], ['b'], ['b', 'c'], ['a']] }, 4);
	// ordem 2, 1, 0, 3: b = 1 + 1/2, c = 1, a = 1/3 + 1/4
	assert.equal(d.propor(Float64Array.from([0.5, 0.8, 0.9, 0.1]), 'HG'), 'b');
});
await teste('voto: só os primeiros votam', () => {
	const d = dicionarioDeBrincar({ HG: [['a'], ['b'], ['b'], ['b']] }, 4);
	assert.equal(d.propor(Float64Array.from([0.9, 0.1, 0.2, 0.3]), 'HG', 1), 'a');
});
await teste('pontuação: sem correções a ordem é a do cosseno', () => {
	const p = pontuar(Float64Array.from([0.5, 0.8, 0.9, 0.1]), [], 0.3);
	assert.deepEqual(
		Array.from(p.keys()).sort((i, j) => p[j] - p[i]),
		[2, 1, 0, 3]
	);
});
await teste('nota: 5 se tem o valor, 3 se tem um do mesmo grupo', () => {
	// Grupos g1 = {a, b} e g2 = {c}; o gesto 3 está anotado com o próprio grupo g1.
	const d = dicionarioDeBrincar(
		{ H: [['a'], ['b'], ['c'], ['g1']], HG: [['g1'], ['g1'], ['g2'], ['g1']] },
		4
	);
	// Valor fino com pai: irmãos e o pai são aparentados.
	assert.deepEqual(Array.from(d.nota('configuracao', 'a', 'g1')), [5, 3, 0, 3]);
	// Sem o pai, não há aparentados.
	assert.deepEqual(Array.from(d.nota('configuracao', 'a')), [5, 0, 0, 0]);
	// Valor de grupo: exato só quem tem o grupo, os filhos são aparentados.
	assert.deepEqual(Array.from(d.nota('configuracao', 'g1')), [3, 3, 0, 5]);
	// Parâmetros sem grupos: só exato.
	const m = dicionarioDeBrincar({ M: [['x'], ['y']] }, 2);
	assert.deepEqual(Array.from(m.nota('movimento', 'x')), [5, 0]);
});
await teste('pontuação: pesos da pesquisa por parâmetros, corrigidos a dobrar', () => {
	const d = dicionarioDeBrincar({ HG: [['A'], ['B']], H: [['A'], ['B']], M: [['M1'], ['M2']] }, 2);
	const prop = { configuracao: 'A', localizacao: null, movimento: 'M1' };
	const t = d.termos({ configuracao: ['A'], movimento: ['M2'] }, prop);
	// A é o proposto (100 x 1); M2 foi escolhido pela pessoa (80 x 2).
	assert.deepEqual(
		t.map((x) => x.peso),
		[100, 160]
	);
	// Com w = 1 fica só a fração: gesto 0 = 100*5 / (260*5), gesto 1 = 160*5 / (260*5).
	const p = pontuar(Float64Array.from([0, 0]), t, 1);
	assert.ok(Math.abs(p[0] - 100 / 260) < 1e-12 && Math.abs(p[1] - 160 / 260) < 1e-12);
	assert.deepEqual(propostosComoPedidos(prop), { configuracao: ['A'], movimento: ['M1'] });
});
await teste('correções: deixar só o proposto não conta', () => {
	const prop = { configuracao: 'A', localizacao: null, movimento: 'M1' };
	assert.deepEqual(corrigidos({ configuracao: ['A'], localizacao: [] }, prop), {});
	assert.deepEqual(corrigidos({ movimento: ['M2', 'M1'] }, prop), { movimento: ['M1', 'M2'] });
	assert.deepEqual(corrigidos({ expressao: ['CO'] }, prop), { expressao: ['CO'] });
});

// ------------------------------------------------------------ contra a referência em Python
const meta = JSON.parse(ler('dicionario.json').toString()) as Meta;
const bin = ler('dicionario.bin');
const dic = new Dicionario(meta, new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4));
const ref = JSON.parse(ler('referencia.json').toString()) as { w: number; casos: Caso[] };
console.log(`\n${ref.casos.length} gestos de referência, ${dic.n} no dicionário`);

await teste('pré-processamento igual ao pilot.preprocess', () => {
	let m = 0;
	for (const c of ref.casos.filter((c) => c.x)) {
		m = Math.max(m, maxDif(preprocessar(Float32Array.from(c.pontos)), c.x!));
	}
	assert.ok(m < 1e-4, `diferença máxima ${m}`);
	console.log(`     diferença máxima ${m.toExponential(1)}`);
});

await teste('modelo ONNX dá o mesmo vetor que o PyTorch', async () => {
	ort.env.wasm.numThreads = 1;
	const sessao = await ort.InferenceSession.create(new Uint8Array(ler('modelo.onnx')));
	let m = 0;
	for (const c of ref.casos) {
		const x = preprocessar(Float32Array.from(c.pontos));
		const out = await sessao.run({
			x: new ort.Tensor('float32', x, [1, meta.canais, meta.frames, 49]),
		});
		m = Math.max(m, maxDif(out.z.data as Float32Array, c.vetor));
	}
	assert.ok(m < 1e-4, `diferença máxima ${m}`);
	console.log(`     diferença máxima ${m.toExponential(1)}`);
});

await teste('a proposta é a mesma e cada gesto fica em 1.º só pela semelhança', () => {
	let primeiros = 0;
	for (const c of ref.casos) {
		const cos = dic.semelhancas(c.vetor);
		const prop = dic.proposta(cos);
		assert.deepEqual(prop, c.propostos, `proposta diferente no gesto ${c.id}`);
		assert.equal(dic.lista(cos, {}, prop, {}, ref.w)[0].id, c.id, `gesto ${c.id} não ficou em 1.º`);
		// Com os propostos a contar, o próprio gesto pode descer se a proposta não for a dele.
		if (dic.lista(cos, propostosComoPedidos(prop), prop, {}, ref.w)[0].id === c.id) primeiros++;
	}
	console.log(`     com os propostos, ${primeiros} de ${ref.casos.length} ficam em 1.º`);
});

await teste('listas iguais, com os propostos, sem parâmetros e com correções', () => {
	let listas = 0;
	let trocas = 0;
	let maxPont = 0;
	for (const c of ref.casos) {
		const cos = dic.semelhancas(c.vetor);
		const prop = dic.proposta(cos);
		for (const l of c.listas) {
			const corr = corrigidos(l.parametros, prop);
			assert.deepEqual(corr, l.corrigidos, `correções diferentes no gesto ${c.id}`);
			const lista = dic.lista(cos, l.parametros, prop, l.grupos, ref.w);
			const pontPy = new Map(l.ids.map((id, i) => [id, l.pontuacao[i]]));
			for (let i = 0; i < lista.length; i++) {
				maxPont = Math.max(maxPont, Math.abs(lista[i].pontuacao - pontPy.get(lista[i].id)!));
				// Uma troca de lugar só é aceitável entre gestos praticamente empatados.
				if (lista[i].id !== l.ids[i]) {
					trocas++;
					const d = Math.abs(pontPy.get(lista[i].id)! - pontPy.get(l.ids[i])!);
					assert.ok(
						d <= 2e-4,
						`gesto ${c.id}, lugar ${i + 1}: troca entre pontuações ${d} diferentes`
					);
				}
			}
			listas++;
		}
	}
	assert.ok(maxPont <= 2e-4, `pontuação difere até ${maxPont}`);
	console.log(
		`     ${listas} listas; pontuação difere até ${maxPont.toExponential(1)}; ${trocas} trocas entre empatados`
	);
});

console.log(falhas ? `\n${falhas} teste(s) falharam.` : '\nTodos os testes passaram.');
process.exit(falhas ? 1 : 0);
