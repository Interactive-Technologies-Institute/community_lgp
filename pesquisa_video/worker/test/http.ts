// Testa o Worker por HTTP. Com o Worker a correr noutro terminal (npm run assets:local, uma vez,
// e depois npm run dev):   npm run test:http [-- --url http://127.0.0.1:8787]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const url = process.argv.includes('--url')
	? process.argv[process.argv.indexOf('--url') + 1]
	: 'http://127.0.0.1:8787';
const ORIGEM = 'http://localhost:5173';
const ref = JSON.parse(
	readFileSync(new URL('../../assets/referencia.json', import.meta.url), 'utf8')
);

let falhas = 0;
async function teste(nome: string, fn: () => Promise<void>) {
	try {
		await fn();
		console.log(`ok   ${nome}`);
	} catch (e) {
		falhas++;
		console.log(`FALHA ${nome}\n     ${(e as Error).message}`);
	}
}

const binario = (pontos: number[]) => new Uint8Array(Float32Array.from(pontos).buffer);
async function post(rota: string, corpo: BodyInit, tipo: string, origem = ORIGEM) {
	const r = await fetch(url + rota, {
		method: 'POST',
		body: corpo,
		headers: { 'Content-Type': tipo, Origin: origem },
	});
	return { r, corpo: await r.json() };
}
const pesquisa = (pontos: number[]) =>
	post('/pesquisa', binario(pontos), 'application/octet-stream');
const reordenar = (obj: unknown) => post('/reordenar', JSON.stringify(obj), 'application/json');

await teste('pesquisa: o mesmo 1.º que a referência, com a mesma proposta', async () => {
	const t = Date.now();
	for (const c of ref.casos.slice(0, 12)) {
		const { r, corpo } = await pesquisa(c.pontos);
		assert.equal(r.status, 200, JSON.stringify(corpo));
		// A lista inicial já conta com os propostos: é o primeiro caso da referência.
		assert.equal(corpo.resultados[0].id, c.listas[0].ids[0], `1.º diferente no gesto ${c.id}`);
		assert.deepEqual(corpo.propostos, c.propostos);
		assert.equal(corpo.vetor.length, 256);
	}
	console.log(`     12 pesquisas em ${((Date.now() - t) / 1000).toFixed(1)} s`);
});

await teste('reordenar: mesmas correções e mesmo 1.º que a referência', async () => {
	for (const c of ref.casos.slice(0, 6)) {
		const { corpo: p } = await pesquisa(c.pontos);
		for (const l of c.listas) {
			const { r, corpo } = await reordenar({
				vetor: p.vetor,
				parametros: l.parametros,
				grupos: l.grupos,
			});
			assert.equal(r.status, 200, JSON.stringify(corpo));
			assert.deepEqual(corpo.corrigidos, l.corrigidos);
			assert.equal(corpo.resultados[0].id, l.ids[0]);
			assert.equal(corpo.resultados.length, l.ids.length);
		}
	}
});

await teste('erros: pedidos inválidos', async () => {
	const c = ref.casos[0];
	const { corpo: p } = await pesquisa(c.pontos);
	assert.equal(
		(await post('/pesquisa', new Uint8Array(7), 'application/octet-stream')).r.status,
		400
	);
	const semMaos = c.pontos.map((v: number, i: number) => (Math.floor(i / 2) % 75 >= 33 ? 0 : v));
	const sm = await pesquisa(semMaos);
	assert.equal(sm.r.status, 422);
	assert.match(sm.corpo.detail, /mãos/);
	assert.equal((await reordenar({ vetor: [1, 2], parametros: {} })).r.status, 422);
	// Um valor que nenhum gesto tem não é erro: não dá pontos a ninguém, a ordem fica a do vídeo.
	const xpto = await reordenar({ vetor: p.vetor, parametros: { configuracao: ['xpto'] } });
	assert.equal(xpto.r.status, 200);
	assert.deepEqual(xpto.corpo.corrigidos, { configuracao: ['xpto'] });
	assert.equal(xpto.corpo.resultados[0].id, c.id);
	assert.equal(
		(await reordenar({ vetor: p.vetor, parametros: { configuracao: [''] } })).r.status,
		422
	);
	assert.equal((await reordenar({ vetor: p.vetor, parametros: { HG: ['4uEj'] } })).r.status, 422);
	assert.equal((await reordenar({ vetor: p.vetor, parametros: {}, w: 2 })).r.status, 422);
	assert.equal(
		(await reordenar({ vetor: p.vetor, parametros: {}, grupos: { a: 1 } })).r.status,
		422
	);
	assert.equal((await post('/reordenar', 'não é json', 'application/json')).r.status, 422);
	assert.equal((await fetch(url + '/outra', { method: 'POST' })).status, 404);
});

await teste('CORS: só as origens aceites', async () => {
	const pre = await fetch(url + '/pesquisa', { method: 'OPTIONS', headers: { Origin: ORIGEM } });
	assert.equal(pre.status, 204);
	assert.equal(pre.headers.get('Access-Control-Allow-Origin'), ORIGEM);
	const { r } = await post('/reordenar', '{}', 'application/json', 'https://outro-site.example');
	assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
});

console.log(falhas ? `\n${falhas} teste(s) falharam.` : '\nTodos os testes passaram.');
process.exit(falhas ? 1 : 0);
