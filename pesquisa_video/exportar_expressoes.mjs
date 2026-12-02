#!/usr/bin/env node
// Exporta a expressão facial de cada gesto do Supabase para prototipo_local/lgp_expressoes.csv.
// Só leitura (dois select, com a chave pública). Volta a correr se as anotações mudarem.
//
//     node pesquisa_video/exportar_expressoes.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const env = {};
for (const linha of readFileSync('.env.local', 'utf8').split('\n')) {
	const m = linha.match(/^([A-Z_]+)=(.*)$/);
	if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const supabase = createClient(env.PUBLIC_SUPABASE_URL, env.PUBLIC_SUPABASE_ANON_KEY, {
	auth: { persistSession: false },
});

const ids = readFileSync('prototipo_local/lgp_dicionario.csv', 'utf8')
	.split('\n')
	.slice(1)
	.filter(Boolean)
	.map((linha) => Number(linha.split(',')[0]));

const { data: parametros, error } = await supabase
	.from('parameters')
	.select('id,code')
	.eq('tipo', 'expressao facial');
if (error) throw error;
const codigos = new Map(parametros.map((p) => [p.id, p.code]));

const linhas = new Map();
for (let i = 0; i < ids.length; i += 200) {
	const { data, error: erro } = await supabase
		.from('signs')
		.select('id,annotation')
		.in('id', ids.slice(i, i + 200));
	if (erro) throw erro;
	for (const sign of data) {
		const valores = (sign.annotation?.expression ?? []).map((id) => codigos.get(id));
		if (valores.includes(undefined)) throw new Error(`Expressão desconhecida no gesto ${sign.id}`);
		linhas.set(sign.id, valores.join(';'));
	}
}
const emFalta = ids.filter((id) => !linhas.has(id));
if (emFalta.length) throw new Error(`Gestos sem linha no Supabase: ${emFalta.join(', ')}`);

writeFileSync(
	'prototipo_local/lgp_expressoes.csv',
	['id,E', ...ids.map((id) => `${id},${linhas.get(id)}`)].join('\n') + '\n'
);
console.log(`Escrito prototipo_local/lgp_expressoes.csv: ${ids.length} gestos.`);
