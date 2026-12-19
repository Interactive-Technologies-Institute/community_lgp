# Pesquisa por vídeo

Grava-se ou carrega-se um gesto na página do dicionário (separador **Vídeo**) e aparecem os gestos mais
parecidos, com a configuração, a localização e o movimento propostos na mesma barra da pesquisa por
gesto. A lista nunca é filtrada, só ordenada, por
`(1 - w) * z(semelhança) + w * fração dos parâmetros`, com `w = 0.3`. A fração usa os pesos e as
notas da pesquisa só por parâmetros (`get_closest_signs`): configuração 100, localização 90, movimento
80, orientação 70, expressão 60; nota 5 se o gesto tem o valor, 3 se tem um valor do mesmo grupo. É a
soma de peso x nota a dividir pelo máximo possível. A lista inicial já conta com os propostos; um
valor escolhido pela pessoa (diferente do proposto) pesa o dobro, e um parâmetro vazio ou não
reconhecido não conta.

## Como funciona

```
browser                                         Cloudflare
─────────────────────────────────────           ──────────────────────────────────────────
câmara / vídeo carregado                         Worker "pesquisa-video-lgp" (worker/)
  │                                                POST /pesquisa
  ▼                                                  pré-processamento (nucleo.ts)
MediaPipe Holistic (video-search-pose.ts)            modelo ONNX (onnxruntime-web)
  │  pontos: frames x 75 x 2  ─────────────────►     cosseno com os 2341 gestos
  │                                                  voto do top-10 -> parâmetros propostos
  │  ◄──────── lista, propostos, vetor ─────────     
  │                                                POST /reordenar (vetor + parâmetros)
  ▼                                                  lista reordenada (não guarda nada)
cartões (Supabase, só select)                    R2 privado "pesquisa-video":
                                                   modelo.onnx, dicionario.bin, dicionario.json
```

- **O vídeo nunca sai do dispositivo.** O browser extrai a pose com o MediaPipe Holistic (a mesma
  solução e as mesmas opções com que o dicionário foi processado em Python) e só envia os pontos.
  Ao gravar, a pose é extraída durante a gravação; um vídeo carregado é percorrido a 30 frames/s.
- **O Worker não guarda nada.** Para reordenar, o browser devolve-lhe o vetor da pesquisa (256 números).
- O MediaPipe vem do jsDelivr, numa versão fixa (`@mediapipe/holistic@0.5.1675471629`): ~30 MB na
  primeira vez, depois em cache. Só é carregado quando se abre o separador Vídeo.

## Ficheiros

| Ficheiro | O quê |
| --- | --- |
| `worker/src/nucleo.ts` | Pré-processamento, voto e pontuação (tradução de `pilot.py` e `referencia.py`) |
| `worker/src/modelo.ts` | Carrega o modelo e o dicionário do R2, uma vez por instância |
| `worker/src/index.ts` | `/pesquisa`, `/reordenar`, CORS e erros |
| `worker/test/paridade.ts` | O Worker tem de calcular o mesmo que a referência em Python |
| `worker/test/http.ts` | Testes por HTTP com o Worker a correr |
| `referencia.py` | Implementação de referência em Python (não corre em produção) |
| `exportar_modelo.py` | Gera `assets/modelo.onnx`, `dicionario.bin` e `dicionario.json` |
| `gerar_referencia.py` | Gera `assets/referencia.json`, os resultados esperados dos testes |
| `exportar_expressoes.mjs` | Exporta do Supabase a expressão facial de cada gesto (só leitura) |
| `src/lib/components/dictionary/video-search-pose.ts` | MediaPipe no browser |
| `src/lib/components/dictionary/video-search-api.ts` | Chamadas ao Worker |

`assets/` e `prototipo_local/` não vão para o git: têm os pesos do modelo e os dados.

## Gerar os ficheiros do modelo

É preciso `prototipo_local/` (`grande_mao.pt`, `ASL-citizen-code/`, `poses_lgp.npz`,
`lgp_dicionario.csv`, `pilot.py`) e o ambiente `~/.venv-pose` (MediaPipe 0.10.21, torch, `onnx==1.16.2`,
`onnxruntime`; o `onnx` mais recente exige um protobuf incompatível com o MediaPipe). Na raiz:

```bash
node pesquisa_video/exportar_expressoes.mjs                # se as anotações mudaram
~/.venv-pose/bin/python pesquisa_video/exportar_modelo.py   # confirma que o ONNX bate com o PyTorch
~/.venv-pose/bin/python pesquisa_video/gerar_referencia.py  # para os testes
```

Repete-se quando o modelo ou o dicionário mudam, e depois carregam-se os ficheiros no R2 (abaixo).

## Correr localmente

```bash
# Worker (em pesquisa_video/worker)
npm install
npm run assets:local     # uma vez: põe os 3 ficheiros no R2 local
npm run dev              # http://127.0.0.1:8787

# Página (na raiz, noutro terminal)
npm run dev -- --port 5173
```

Abre <http://localhost:5173/dictionary> e escolhe **Vídeo**. A página usa o Worker local por omissão;
noutro endereço, define `VITE_PESQUISA_VIDEO_URL`. O Worker só aceita as origens em `ORIGENS`
(`worker/wrangler.toml`).

## Testes

```bash
cd pesquisa_video/worker
npm run check            # tipos
npm test                 # paridade com o Python: pré-processamento, modelo, proposta e listas
npm run test:http        # com o Worker a correr: respostas, erros e CORS
```

## Publicar (Cloudflare)

Uma vez, com `npx wrangler login` feito, em `pesquisa_video/worker`:

1. Criar o bucket privado e carregar os ficheiros:
   ```bash
   npx wrangler r2 bucket create pesquisa-video
   npm run assets:remoto
   ```
2. Em `wrangler.toml`, acrescentar a `ORIGENS` o domínio de produção e o dos previews do Pages
   (por exemplo `https://dicionario.exemplo.pt,https://*.projeto.pages.dev`).
3. `npm run deploy`. O endereço do Worker aparece no fim (`https://pesquisa-video-lgp.<conta>.workers.dev`).
4. No Pages (Settings → Environment variables), definir `VITE_PESQUISA_VIDEO_URL` com esse endereço,
   em Production e em Preview, e voltar a publicar a página.

Para atualizar o modelo ou o dicionário: gerar os ficheiros, `npm run assets:remoto`. As instâncias
do Worker que já estão a correr continuam com os ficheiros antigos até reiniciarem; um
`npm run deploy` força-as a reiniciar.

## Privacidade

- O vídeo e as imagens da câmara ficam no browser. Para o Worker vão só os pontos da pose.
- O Worker não guarda as pesquisas nem as escreve nos logs; nos erros não devolve detalhes.
- O Supabase e o bucket público dos vídeos recebem os ids e os links dos gestos da lista (para mostrar
  os cartões), o que deixa perceber que gestos saíram numa pesquisa, mas nunca o vídeo ou a pose.
- A página só faz leituras no Supabase (`select` em `signs`, em `video-search-api.ts`).

## Notas

- No browser, o MediaPipe processa ~10 frames/s num portátil com GPU integrada (o Python usou todos
  os frames dos vídeos do dicionário). Nos testes, os gestos foram reconhecidos na mesma.
- Em 20 vídeos do dicionário, os pontos do MediaPipe em JS ficaram a ~1–3 px dos do Python (em 720p) e
  todos os gestos ficaram em 1.º, como em Python.
- O MediaPipe Holistic em JS é a versão legada (já não é atualizada), escolhida por dar os mesmos
  pontos que o Python. Se um dia falhar num browser, a mensagem de erro aparece em vez de ficar à
  espera; o erro original fica na consola.

## Por confirmar no dclgp

Estes pares têm exatamente a mesma pose em `poses_lgp.npz`, e numa pesquisa empatam no mesmo lugar:

| Ids | Gestos | |
| --- | --- | --- |
| 3084, 3085 | VEGAN, VERBO | nomes diferentes |
| 1451, 1453 | GRAMÁTICA, GRUPO | nomes diferentes |
| 2943, 3026 | CONVERSAR, PUBLICIDADE | nomes diferentes |
| 30, 2031 | TIO, TIO | possível duplicado |
| 28, 2029 | AVÔ, AVÔ | possível duplicado |
