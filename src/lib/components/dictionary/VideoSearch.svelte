<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { Loader2, Check, Pause, Play, RotateCcw, Upload } from 'lucide-svelte';
	import type { SupabaseClient } from '@supabase/supabase-js';
	import type { Parameter } from '@/types/types';
	import VideoSearchParameters from './VideoSearchParameters.svelte';
	import { pesquisar, VideoSearchError } from './video-search-api';
	import {
		aquecerPose,
		CapturaAoVivo,
		PoseError,
		poseDeFicheiro,
		prepararPose,
	} from './video-search-pose';
	import {
		clearVideoSearch,
		videoSearchId,
		showVideoSearchPage,
		videoSearchProposed,
		videoSearchStage,
	} from './video-search-state';

	export let supabase: SupabaseClient;
	export let parameters: Parameter[];

	const MAX_RECORD_MS = 5000;
	const MIN_LOADING_MS = 700;
	const DONE_MS = 800;

	type Stage = 'loading' | 'idle' | 'countdown' | 'rec' | 'done' | 'processing' | 'results';

	let stage: Stage = 'loading';
	let videoEl: HTMLVideoElement;
	let canvasEl: HTMLCanvasElement;
	let stream: MediaStream | null = null;
	// A pose é extraída durante a gravação. O vídeo nunca é enviado: só fica em memória, para a
	// pessoa o rever na miniatura dos resultados.
	let captura: CapturaAoVivo | null = null;
	let gravador: MediaRecorder | null = null;
	let gravacaoUrl = '';
	// A gravação da câmara mostra-se em espelho, como a pré-visualização; um vídeo carregado não.
	let gravacaoEspelho = false;
	let thumbVideo: HTMLVideoElement;
	let thumbTempo = 0;
	let thumbDuracao = 0;
	let thumbPausado = true;
	let thumbJaReproduziu = false;
	let cameraReady = false;
	let poseReady = false;
	// Vídeo carregado: progresso da análise, de 0 a 1.
	let analisando = false;
	let analise = 0;
	let fileInput: HTMLInputElement;
	let fromUpload = false;
	let controller: AbortController | null = null;
	let pesquisaAtual = 0;
	// Frame e vídeo mostrados na miniatura: só conta o da gravação ou do vídeo mais recente.
	let previewAtual = 0;
	// O componente saiu da página (outro separador): o que ainda estiver a meio não continua.
	let destruido = false;
	let errorMessage = '';
	let frozenFrame = '';
	let countdownValue = 3;
	let elapsedMs = 0;
	let recordedSeconds = 0;
	let recordedMs = 0;

	let timers: ReturnType<typeof setTimeout>[] = [];
	let intervals: ReturnType<typeof setInterval>[] = [];

	function after(ms: number, fn: () => void) {
		timers.push(setTimeout(fn, ms));
	}

	function every(ms: number, fn: () => void) {
		intervals.push(setInterval(fn, ms));
	}

	function clearAllTimers() {
		timers.forEach(clearTimeout);
		intervals.forEach(clearInterval);
		timers = [];
		intervals = [];
	}

	function formatSeconds(totalSeconds: number) {
		return `0:${String(Math.max(0, totalSeconds)).padStart(2, '0')}`;
	}

	function formatTempo(segundos: number) {
		const s = Math.max(0, Math.floor(segundos));
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	}

	// O webm do MediaRecorder às vezes não traz a duração (Infinity): usa-se a medida na gravação.
	$: duracaoTotal =
		Number.isFinite(thumbDuracao) && thumbDuracao > 0 ? thumbDuracao : recordedMs / 1000;
	$: thumbProgresso = duracaoTotal > 0 ? Math.min(100, (thumbTempo / duracaoTotal) * 100) : 0;

	function definirGravacao(url: string, espelho: boolean) {
		if (gravacaoUrl) URL.revokeObjectURL(gravacaoUrl);
		gravacaoUrl = url;
		gravacaoEspelho = espelho;
		thumbTempo = 0;
		thumbDuracao = 0;
		thumbJaReproduziu = false;
	}

	function iniciarGravador() {
		if (!stream || typeof MediaRecorder === 'undefined') return;
		const vez = previewAtual;
		const partes: Blob[] = [];
		let este: MediaRecorder;
		try {
			este = new MediaRecorder(stream);
		} catch {
			return; // sem gravação para rever, a miniatura fica só com o frame
		}
		este.ondataavailable = (e) => {
			if (e.data.size) partes.push(e.data);
		};
		este.onstop = () => {
			// Entretanto gravou-se de novo ou saiu-se do separador: esta gravação já não conta.
			if (vez !== previewAtual || destruido || !partes.length) return;
			definirGravacao(URL.createObjectURL(new Blob(partes, { type: este.mimeType })), true);
		};
		este.start();
		gravador = este;
	}

	function pararGravador() {
		if (gravador && gravador.state !== 'inactive') gravador.stop();
		gravador = null;
	}

	function alternarReproducao() {
		if (!thumbVideo) return;
		if (thumbVideo.paused) {
			thumbJaReproduziu = true;
			thumbVideo.play().catch(() => {});
		} else {
			thumbVideo.pause();
		}
	}

	$: elapsedSeconds = Math.min(5, Math.floor(elapsedMs / 1000));
	$: progressPercent =
		stage === 'rec'
			? Math.min(100, (elapsedMs / MAX_RECORD_MS) * 100)
			: stage === 'processing' && analisando
				? analise * 100
				: stage === 'done' || stage === 'processing'
					? 100
					: 0;

	$: stepLabel =
		stage === 'processing'
			? 'PASSO 3 DE 3'
			: stage === 'rec' || stage === 'done'
				? 'PASSO 2 DE 3'
				: 'PASSO 1 DE 3';

	$: title =
		stage === 'countdown'
			? 'Prepare-se…'
			: stage === 'rec'
				? `A gravar · ${formatSeconds(elapsedSeconds)} / 0:05`
				: stage === 'done'
					? 'Gravação concluída'
					: stage === 'processing'
						? ''
						: 'Grave o gesto que procura';

	$: help =
		stage === 'countdown'
			? 'A gravação começa a seguir.'
			: stage === 'rec'
				? 'Carregue em Parar quando terminar.'
				: stage === 'done'
					? `${formatSeconds(recordedSeconds)} gravados.`
					: stage === 'processing'
						? analisando
							? 'A analisar o vídeo no seu dispositivo.'
							: 'A comparar com o dicionário.'
						: 'Faça o gesto uma vez. Máximo 5 segundos.';

	function carregarPose() {
		return prepararPose().then(
			() => true,
			(err) => {
				errorMessage =
					err instanceof PoseError ? err.message : 'Não foi possível preparar o reconhecimento.';
				return false;
			}
		);
	}

	// A câmara e o reconhecimento (MediaPipe) preparam-se ao mesmo tempo; só se pode gravar com os dois.
	async function initCamera() {
		const startedAt = Date.now();
		const pose = carregarPose();
		try {
			// 16:9, como os vídeos do dicionário: a pose é normalizada pela largura e pela altura
			// da imagem, por isso outra proporção deformava-a em relação ao dicionário.
			const s = await navigator.mediaDevices.getUserMedia({
				video: { width: { ideal: 1280 }, height: { ideal: 720 } },
				audio: false,
			});
			// Saiu do separador enquanto o browser pedia autorização: desliga já a câmara.
			if (destruido) {
				s.getTracks().forEach((track) => track.stop());
				return;
			}
			stream = s;
		} catch (err) {
			errorMessage = 'Não foi possível aceder à câmara.';
		}
		if (destruido) return;
		if (stream && stage === 'loading') {
			await tick();
			if (videoEl) {
				videoEl.srcObject = stream;
				await videoEl.play().catch(() => {});
			}
		}
		cameraReady = true;
		poseReady = await pose;
		if (destruido) return;
		if (poseReady && stream && videoEl && stage === 'loading') {
			// Se falhar, a gravação mostra o erro; aqui não interrompe nada.
			await aquecerPose(videoEl).catch(() => {});
			if (destruido) return;
		}

		const remaining = Math.max(0, MIN_LOADING_MS - (Date.now() - startedAt));
		// Se entretanto já se carregou um vídeo, não volta ao início.
		after(remaining, () => {
			if (stage === 'loading') stage = 'idle';
		});
	}

	async function beginCountdown() {
		if (!stream) return;
		errorMessage = '';
		// O MediaPipe não arrancou à primeira (ex.: falha de rede): tenta outra vez.
		if (!poseReady) {
			stage = 'loading';
			poseReady = await carregarPose();
			if (destruido || stage !== 'loading') return;
			stage = 'idle';
			if (!poseReady) return;
		}
		stage = 'countdown';
		countdownValue = 3;

		const tickDown = () => {
			countdownValue -= 1;
			if (countdownValue <= 0) {
				beginRecording();
			} else {
				after(1000, tickDown);
			}
		};
		after(1000, tickDown);
	}

	function cancelCountdown() {
		clearAllTimers();
		stage = 'idle';
	}

	function beginRecording() {
		if (!stream || !videoEl) return;
		stage = 'rec';
		elapsedMs = 0;
		fromUpload = false;

		captura = new CapturaAoVivo(videoEl);
		captura.iniciar().catch(() => failSearch('Não foi possível preparar o reconhecimento.'));
		definirGravacao('', false);
		iniciarGravador();

		const startedAt = Date.now();
		every(100, () => {
			elapsedMs = Date.now() - startedAt;
			if (elapsedMs >= MAX_RECORD_MS) {
				stopRecording();
			}
		});
	}

	function captureFrame() {
		if (!videoEl || !canvasEl) return;
		const width = videoEl.videoWidth || 640;
		const height = videoEl.videoHeight || 360;
		canvasEl.width = width;
		canvasEl.height = height;

		const ctx = canvasEl.getContext('2d');
		if (!ctx) return;

		// Mirror the frame so it matches the mirrored live preview the person just saw.
		ctx.translate(width, 0);
		ctx.scale(-1, 1);
		ctx.drawImage(videoEl, 0, 0, width, height);
		frozenFrame = canvasEl.toDataURL('image/jpeg', 0.85);
	}

	function stopRecording() {
		if (stage !== 'rec') return;
		clearAllTimers();
		recordedSeconds = Math.max(1, Math.round(elapsedMs / 1000));
		recordedMs = elapsedMs;
		captureFrame();
		pararGravador();

		const pontos = captura?.parar() ?? Promise.resolve(new Float32Array());
		captura = null;
		stage = 'done';
		// "Gravar novamente" (ou sair do separador) entretanto: esta gravação já não conta.
		const gravacao = pesquisaAtual;
		const atual = () => gravacao === pesquisaAtual && !destruido;
		after(DONE_MS, async () => {
			let p: Float32Array;
			try {
				p = await pontos;
			} catch (err) {
				if (atual()) {
					failSearch(
						err instanceof PoseError ? err.message : 'Não foi possível concluir a pesquisa.'
					);
				}
				return;
			}
			if (atual()) startProcessing(p);
		});
	}

	function handleFileChosen() {
		const file = fileInput.files?.[0];
		fileInput.value = '';
		if (!file) return;
		errorMessage = '';
		fromUpload = true;
		frozenFrame = '';
		captureFileFrame(file);
		recordedMs = 0;
		definirGravacao(URL.createObjectURL(file), false);
		startProcessing(file);
	}

	// Mostra na moldura um frame do vídeo carregado; se o browser não o conseguir abrir, fica vazia.
	function captureFileFrame(file: File) {
		const vez = ++previewAtual;
		const url = URL.createObjectURL(file);
		const preview = document.createElement('video');
		preview.muted = true;
		preview.preload = 'auto';
		preview.onloadeddata = () => {
			preview.currentTime = Math.min(preview.duration / 2 || 0, 1);
		};
		preview.onseeked = () => {
			// Entretanto gravou-se de novo ou carregou-se outro vídeo: este frame já não conta.
			if (vez !== previewAtual || !fromUpload || destruido || !canvasEl) {
				URL.revokeObjectURL(url);
				return;
			}
			canvasEl.width = preview.videoWidth;
			canvasEl.height = preview.videoHeight;
			canvasEl.getContext('2d')?.drawImage(preview, 0, 0);
			frozenFrame = canvasEl.toDataURL('image/jpeg', 0.85);
			URL.revokeObjectURL(url);
		};
		preview.onerror = () => URL.revokeObjectURL(url);
		preview.src = url;
	}

	// `origem`: os pontos de uma gravação, ou um vídeo carregado, que é analisado aqui no dispositivo.
	async function startProcessing(origem: Float32Array | File) {
		stage = 'processing';
		videoSearchStage.set('processing');
		clearVideoSearch();

		// Gravar de novo durante a pesquisa cancela-a: a resposta antiga já não conta.
		const pedido = ++pesquisaAtual;
		controller = new AbortController();
		analise = 0;
		analisando = origem instanceof File;
		try {
			const pontos =
				origem instanceof File
					? await poseDeFicheiro(
							origem,
							(fracao) => {
								if (pedido === pesquisaAtual) analise = fracao;
							},
							controller.signal
						)
					: origem;
			if (pedido !== pesquisaAtual) return;
			analisando = false;
			if (!pontos.length) throw new PoseError('A gravação ficou vazia. Tente de novo.');
			const { id, propostos, resultados } = await pesquisar(pontos, controller.signal);
			if (pedido !== pesquisaAtual) return;
			await showVideoSearchPage(supabase, resultados, 1);
			if (pedido !== pesquisaAtual) return;
			videoSearchProposed.set(propostos);
			videoSearchId.set(id);
			stage = 'results';
			videoSearchStage.set('results');
		} catch (err) {
			if (pedido !== pesquisaAtual) return;
			if (err instanceof DOMException && err.name === 'AbortError') return;
			const conhecido = err instanceof VideoSearchError || err instanceof PoseError;
			if (!conhecido) console.error(err);
			failSearch(conhecido ? err.message : 'Não foi possível concluir a pesquisa.');
		}
	}

	function failSearch(message: string) {
		recordAgain();
		errorMessage = message;
	}

	async function recordAgain() {
		pesquisaAtual++;
		previewAtual++;
		controller?.abort();
		captura?.parar().catch(() => {});
		captura = null;
		pararGravador();
		definirGravacao('', false);
		analisando = false;
		clearAllTimers();
		frozenFrame = '';
		errorMessage = '';
		clearVideoSearch();
		videoSearchStage.set('idle');
		stage = 'idle';

		await tick();
		if (stream && videoEl) {
			videoEl.srcObject = stream;
			// Rejeita se a pessoa carregar um vídeo logo a seguir e a pré-visualização sair da página.
			await videoEl.play().catch(() => {});
		}
	}

	function handleButtonClick() {
		if (stage === 'idle') beginCountdown();
		else if (stage === 'countdown') cancelCountdown();
		else if (stage === 'rec') stopRecording();
		else if (stage === 'done' || stage === 'processing') recordAgain();
	}

	onMount(() => {
		videoSearchStage.set('idle');
		initCamera();
	});

	onDestroy(() => {
		destruido = true;
		pesquisaAtual++;
		previewAtual++;
		clearAllTimers();
		controller?.abort();
		captura?.parar().catch(() => {});
		pararGravador();
		if (gravacaoUrl) URL.revokeObjectURL(gravacaoUrl);
		stream?.getTracks().forEach((track) => track.stop());
		clearVideoSearch();
		videoSearchStage.set('idle');
	});
</script>

<div class="video-panel-wrapper">
	{#if stage === 'results'}
		<VideoSearchParameters {supabase} {parameters}>
			<div class="thumb-col">
				<div class="thumb">
					{#if gravacaoUrl}
						<!-- svelte-ignore a11y-media-has-caption -->
						<video
							bind:this={thumbVideo}
							bind:currentTime={thumbTempo}
							bind:duration={thumbDuracao}
							bind:paused={thumbPausado}
							src={gravacaoUrl}
							class="video-frozen"
							class:video-mirror={gravacaoEspelho}
							muted
							playsinline
							preload="auto"
						></video>
					{/if}
					<!-- Até à primeira reprodução, o frame congelado (o vídeo podia abrir num frame preto). -->
					{#if frozenFrame && !thumbJaReproduziu}
						<img src={frozenFrame} alt="" class="video-frozen" />
					{/if}
					<span class="thumb-pill">{fromUpload ? 'O seu vídeo' : 'A sua gravação'}</span>
					{#if gravacaoUrl}
						<button
							type="button"
							class="thumb-play"
							class:is-playing={!thumbPausado}
							aria-label={thumbPausado ? 'Reproduzir a sua gravação' : 'Pausar a sua gravação'}
							on:click={alternarReproducao}
						>
							{#if thumbPausado}
								<Play class="h-5 w-5 translate-x-px fill-current" aria-hidden="true" />
							{:else}
								<Pause class="h-5 w-5 fill-current" aria-hidden="true" />
							{/if}
						</button>
						<div class="thumb-bar">
							<span class="thumb-time">
								{formatTempo(thumbTempo)} / {formatTempo(Math.round(duracaoTotal))}
							</span>
							<span class="thumb-track" aria-hidden="true">
								<span class="thumb-fill" style="width: {thumbProgresso}%"></span>
							</span>
						</div>
					{/if}
				</div>
				<button type="button" class="again-btn" on:click={recordAgain}>
					<RotateCcw class="h-4 w-4" aria-hidden="true" />Gravar novamente
				</button>
			</div>
		</VideoSearchParameters>
	{:else}
		<div class="video-search-panel">
			<div class="video-col">
				<div class="video-frame" class:is-rec={stage === 'rec'} class:is-done={stage === 'done'}>
					{#if stage === 'loading' || stage === 'idle' || stage === 'countdown' || stage === 'rec'}
						<!-- svelte-ignore a11y-media-has-caption -->
						<video bind:this={videoEl} class="video-feed" muted playsinline></video>
					{/if}

					{#if (stage === 'done' || stage === 'processing') && frozenFrame}
						<img src={frozenFrame} alt="" class="video-frozen" />
					{/if}

					{#if stage === 'loading'}
						<div class="frame-overlay" role="status" aria-live="polite">
							<Loader2 class="h-8 w-8 animate-spin text-white" aria-hidden="true" />
							<p class="overlay-text">
								{cameraReady ? 'A preparar o reconhecimento…' : 'A ligar a câmara…'}
							</p>
						</div>
					{/if}

					{#if stage === 'countdown'}
						<div class="frame-overlay overlay-dim">
							{#key countdownValue}
								<span class="countdown-number">{countdownValue}</span>
							{/key}
						</div>
					{/if}

					{#if stage === 'rec'}
						<div class="rec-pill">
							<span class="rec-dot" aria-hidden="true"></span>
							REC {formatSeconds(elapsedSeconds)}
						</div>
					{/if}

					{#if stage === 'done'}
						<div class="frame-overlay">
							<div class="done-check">
								<Check class="h-9 w-9 text-white" aria-hidden="true" />
							</div>
						</div>
					{/if}

					{#if stage === 'processing'}
						<div class="frame-overlay overlay-dark" role="status" aria-live="polite">
							<Loader2 class="h-8 w-8 animate-spin text-white" aria-hidden="true" />
							<p class="overlay-text">
								{analisando
									? `A analisar o vídeo… ${Math.round(analise * 100)}%`
									: 'A reconhecer o gesto…'}
							</p>
						</div>
					{/if}
				</div>

				<div class="progress-track">
					<div
						class="progress-fill"
						class:progress-red={stage === 'rec'}
						class:progress-green={stage === 'done' || stage === 'processing'}
						style="width: {progressPercent}%"
					></div>
				</div>
			</div>

			<div class="info-col">
				<span class="step-label">{stepLabel}</span>
				{#if title}
					<h3 class="step-title">{title}</h3>
				{/if}
				{#if help}
					<p class="step-help">{help}</p>
				{/if}

				{#if errorMessage}
					<p class="error-text">{errorMessage}</p>
				{/if}

				<button
					type="button"
					class="video-btn"
					class:btn-primary={stage === 'loading' || stage === 'idle'}
					class:btn-secondary={stage === 'countdown' || stage === 'done' || stage === 'processing'}
					class:btn-stop={stage === 'rec'}
					disabled={stage === 'loading' || (stage === 'idle' && !stream)}
					on:click={handleButtonClick}
				>
					{#if stage === 'loading' || stage === 'idle'}
						<span class="dot" aria-hidden="true"></span>Gravar
					{:else if stage === 'countdown'}
						Cancelar
					{:else if stage === 'rec'}
						<span class="square" aria-hidden="true"></span>Parar
					{:else}
						<RotateCcw class="h-4 w-4" aria-hidden="true" />Gravar novamente
					{/if}
				</button>

				{#if stage === 'idle'}
					<button type="button" class="video-btn btn-secondary" on:click={() => fileInput.click()}>
						<Upload class="h-4 w-4" aria-hidden="true" />Carregar vídeo
					</button>
				{/if}

				{#if stage === 'loading' || stage === 'idle'}
					<p class="privacy-note">
						O vídeo não sai do seu dispositivo: para pesquisar, só enviamos os pontos do corpo e das
						mãos.
					</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

<canvas bind:this={canvasEl} class="hidden-canvas" aria-hidden="true"></canvas>
<input
	bind:this={fileInput}
	type="file"
	accept="video/*"
	class="hidden-canvas"
	aria-label="Carregar vídeo"
	on:change={handleFileChosen}
/>

<style>
	.video-panel-wrapper {
		width: 100%;
		background: #eaf3fd;
		border: 1px solid #d6e6f8;
		border-radius: 12px;
		padding: 24px;
	}

	.video-search-panel {
		display: flex;
		flex-wrap: wrap;
		gap: 24px;
		width: 100%;
	}

	.thumb-col {
		flex: 0 1 224px;
		max-width: 100%;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.thumb {
		position: relative;
		width: 224px;
		max-width: 100%;
		aspect-ratio: 224 / 126;
		border-radius: 6px;
		border: 1px solid #cfe3fb;
		background: #0f1b2d;
		overflow: hidden;
	}

	.thumb-pill {
		position: absolute;
		z-index: 1;
		left: 6px;
		top: 6px;
		background: rgba(20, 20, 40, 0.82);
		color: #fff;
		font-size: 12px;
		line-height: 1.3;
		padding: 2px 7px;
		border-radius: 4px;
	}

	.video-mirror {
		transform: scaleX(-1);
	}

	.thumb-play {
		position: absolute;
		z-index: 1;
		top: 50%;
		left: 50%;
		width: 44px;
		height: 44px;
		transform: translate(-50%, -50%);
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 999px;
		background: rgba(20, 20, 40, 0.82);
		color: #fff;
		cursor: pointer;
		transition: opacity 0.15s ease;
	}

	/* A reproduzir, o botão de pausa só aparece ao passar ou focar, para não tapar o gesto. */
	.thumb-play.is-playing {
		opacity: 0;
	}

	.thumb:hover .thumb-play.is-playing,
	.thumb-play.is-playing:focus-visible {
		opacity: 1;
	}

	.thumb-play:focus-visible {
		outline: 2px solid #fff;
		outline-offset: 2px;
	}

	.thumb-bar {
		position: absolute;
		z-index: 1;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
		padding: 4px 8px 6px;
		background: linear-gradient(transparent, rgba(20, 20, 40, 0.82));
		color: #fff;
		font-size: 12px;
		line-height: 1.2;
		font-variant-numeric: tabular-nums;
	}

	.thumb-track {
		display: block;
		height: 3px;
		border-radius: 2px;
		background: rgba(255, 255, 255, 0.35);
		overflow: hidden;
	}

	.thumb-fill {
		display: block;
		height: 100%;
		background: #fff;
	}

	.again-btn {
		height: 34px;
		width: 224px;
		max-width: 100%;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		background: #fff;
		border: 1px solid #cfe3fb;
		border-radius: 6px;
		color: #3b96f5;
		font-weight: 600;
		font-size: 14px;
		cursor: pointer;
	}

	.again-btn:hover {
		background: #f5f9fe;
	}

	.video-col {
		flex: 1 1 480px;
		max-width: 640px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.video-frame {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: 8px;
		background: #0f1b2d;
		overflow: hidden;
	}

	.video-frame.is-rec {
		box-shadow: 0 0 0 3px #ef4444;
	}

	.video-frame.is-done {
		box-shadow: 0 0 0 3px #22c55e;
	}

	.video-feed,
	.video-frozen {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.video-feed {
		transform: scaleX(-1);
	}

	.frame-overlay {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		text-align: center;
	}

	.overlay-dark {
		background: rgba(15, 27, 45, 0.62);
	}

	.overlay-dim {
		background: rgba(15, 27, 45, 0.35);
	}

	.overlay-text {
		margin: 0;
		color: #fff;
		font-size: 14px;
	}

	.countdown-number {
		font-size: 120px;
		font-weight: 800;
		color: #fff;
		line-height: 1;
		animation: vsPop 0.4s ease;
	}

	.rec-pill {
		position: absolute;
		top: 12px;
		left: 12px;
		display: flex;
		align-items: center;
		gap: 6px;
		background: rgba(15, 27, 45, 0.72);
		color: #fff;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 12px;
		padding: 4px 10px;
		border-radius: 999px;
	}

	.rec-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: #ef4444;
		animation: vsBlink 1s steps(1) infinite;
	}

	.done-check {
		width: 72px;
		height: 72px;
		border-radius: 50%;
		background: #22c55e;
		display: flex;
		align-items: center;
		justify-content: center;
		animation: vsPop 0.3s ease;
	}

	.progress-track {
		height: 4px;
		background: #d6e6f8;
		border-radius: 2px;
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		width: 0%;
		transition: width 0.1s linear;
	}

	.progress-fill.progress-red {
		background: #ef4444;
	}

	.progress-fill.progress-green {
		background: #22c55e;
	}

	.info-col {
		flex: 1 1 280px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 16px;
	}

	.step-label {
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 12px;
		color: #5b7aa3;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.step-title {
		margin: 0;
		font-weight: 700;
		font-size: 22px;
		color: #1f2937;
	}

	.step-help {
		margin: 0;
		font-size: 15px;
		color: #4b5563;
	}

	.privacy-note {
		margin: 0;
		font-size: 13px;
		color: #5b7aa3;
	}

	.error-text {
		margin: 0;
		font-size: 14px;
		color: #b91c1c;
	}

	.video-btn {
		height: 42px;
		padding: 0 20px;
		border-radius: 6px;
		font-weight: 600;
		font-size: 15px;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		border: 1px solid transparent;
		cursor: pointer;
		width: fit-content;
		transition: background-color 0.15s ease;
	}

	.video-btn:disabled {
		background: #bcd8f7;
		color: #fff;
		cursor: not-allowed;
	}

	.btn-primary {
		background: #3b96f5;
		color: #fff;
	}

	.btn-primary:hover:not(:disabled) {
		background: #2f8ae8;
	}

	.btn-secondary {
		background: #fff;
		border-color: #cfe3fb;
		color: #1f2937;
	}

	.btn-secondary:hover {
		background: #f5f9fe;
	}

	.btn-stop {
		background: #fff;
		border-color: #fca5a5;
		color: #b91c1c;
	}

	.btn-stop:hover {
		background: #fef2f2;
	}

	.dot {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: #ef4444;
		box-shadow: 0 0 0 2px #fff;
		display: inline-block;
	}

	.square {
		width: 11px;
		height: 11px;
		border-radius: 2px;
		background: #dc2626;
		display: inline-block;
	}

	.hidden-canvas {
		display: none;
	}

	@keyframes vsPop {
		0% {
			transform: scale(0.6);
		}
		60% {
			transform: scale(1.1);
		}
		100% {
			transform: scale(1);
		}
	}

	@keyframes vsBlink {
		50% {
			opacity: 0;
		}
	}
</style>
