// Carrega o modelo ONNX e o dicionário a partir do R2, uma vez por instância do Worker.
import * as ort from 'onnxruntime-web/wasm';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm';
import { Dicionario, type Meta } from './nucleo';

// Os Workers não compilam WebAssembly a partir de bytes em tempo de execução, só módulos que
// vêm no deploy. O ORT só aceita bytes, por isso recebe um marcador e trocamos o marcador pelo
// módulo já compilado no momento em que o ORT o tenta instanciar.
const MARCADOR = new ArrayBuffer(8);
const instanciar = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (fonte: unknown, imports?: WebAssembly.Imports) => {
	if (fonte === MARCADOR || (fonte as ArrayBufferView)?.buffer === MARCADOR) {
		return { instance: await instanciar(ortWasm, imports), module: ortWasm };
	}
	return instanciar(fonte as BufferSource, imports);
}) as typeof WebAssembly.instantiate;
ort.env.wasm.wasmBinary = MARCADOR;
ort.env.wasm.numThreads = 1;

export interface Bucket {
	get(chave: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

export type Motor = { sessao: ort.InferenceSession; dic: Dicionario };

let motor: Promise<Motor> | null = null;

async function lerDoBucket(bucket: Bucket, chave: string) {
	const obj = await bucket.get(chave);
	if (!obj) throw new Error(`Falta ${chave} no bucket.`);
	return obj.arrayBuffer();
}

/** O motor desta instância; se o carregamento falhar, a próxima chamada tenta de novo. */
export function obterMotor(bucket: Bucket): Promise<Motor> {
	motor ??= (async () => {
		const [modelo, vetores, meta] = await Promise.all([
			lerDoBucket(bucket, 'modelo.onnx'),
			lerDoBucket(bucket, 'dicionario.bin'),
			lerDoBucket(bucket, 'dicionario.json'),
		]);
		const sessao = await ort.InferenceSession.create(new Uint8Array(modelo));
		const dic = new Dicionario(
			JSON.parse(new TextDecoder().decode(meta)) as Meta,
			new Float32Array(vetores)
		);
		return { sessao, dic };
	})().catch((e) => {
		motor = null;
		throw e;
	});
	return motor;
}

/** O vetor (normalizado) de uma pesquisa já pré-processada. */
export async function vetorDe(m: Motor, x: Float32Array): Promise<Float32Array> {
	const { canais, frames } = m.dic.meta;
	const out = await m.sessao.run({ x: new ort.Tensor('float32', x, [1, canais, frames, 49]) });
	return out.z.data as Float32Array;
}
