// Extração da pose no browser, com o MediaPipe Holistic: a mesma solução e as mesmas opções que
// prototipo_local/extract_pose.py usou para o dicionário. O vídeo nunca sai do dispositivo: daqui
// só saem os pontos, (frames x 75 x 2) por linhas, que video-search-api.ts envia ao Worker.
//   pontos 0-32 corpo, 33-53 mão direita, 54-74 mão esquerda; (x, y) normalizados; 0 se em falta.

// Versão fixa: o dicionário foi processado com esta solução e o teste de paridade foi feito com ela.
const VERSAO = '0.5.1675471629';
const BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/holistic@${VERSAO}/`;
const N_CORPO = 33;
const N_MAO = 21;
/** Frames por segundo ao percorrer um vídeo carregado. */
const FPS_FICHEIRO = 30;
/** O mesmo limite do Worker (30 s a 30 fps). */
const MAX_FRAMES = 900;

type Ponto = { x: number; y: number };
type Resultados = {
	poseLandmarks?: Ponto[];
	rightHandLandmarks?: Ponto[];
	leftHandLandmarks?: Ponto[];
};
type Imagem = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement;
interface Holistic {
	setOptions(opcoes: Record<string, unknown>): void;
	onResults(fn: (r: Resultados) => void): void;
	initialize(): Promise<void>;
	send(entrada: { image: Imagem }): Promise<void>;
	reset(): void;
}
declare global {
	interface Window {
		Holistic?: new (config: { locateFile: (f: string) => string }) => Holistic;
	}
}

export class PoseError extends Error {}

let holistic: Promise<Holistic> | null = null;
let ultimo: Resultados | null = null;

function carregarScript() {
	if (window.Holistic) return Promise.resolve();
	return new Promise<void>((resolve, reject) => {
		const s = document.createElement('script');
		s.src = `${BASE}holistic.js`;
		s.crossOrigin = 'anonymous';
		s.onload = () => resolve();
		s.onerror = () => reject(new Error('holistic.js'));
		document.head.appendChild(s);
	});
}

/** Tempo máximo para um frame: se o WebGL do browser falhar, o MediaPipe pode nunca responder. */
const MAX_MS_FRAME = 15000;

async function criarHolistic(): Promise<Holistic> {
	const h = new window.Holistic!({ locateFile: (f) => BASE + f });
	// As opções de mp.solutions.holistic.Holistic(static_image_mode=False, min_detection_confidence=0.5).
	h.setOptions({
		modelComplexity: 1,
		smoothLandmarks: true,
		enableSegmentation: false,
		refineFaceLandmarks: false,
		minDetectionConfidence: 0.5,
		minTrackingConfidence: 0.5,
	});
	h.onResults((r) => (ultimo = r));
	await h.initialize();
	// O primeiro frame demora segundos (o MediaPipe prepara os modelos na GPU). Faz-se já aqui,
	// com uma imagem vazia, para não comer o início da primeira gravação.
	const vazia = document.createElement('canvas');
	vazia.width = 256;
	vazia.height = 144;
	vazia.getContext('2d')?.fillRect(0, 0, vazia.width, vazia.height);
	await h.send({ image: vazia });
	return h;
}

/** Carrega o MediaPipe (~30 MB na primeira vez, depois fica em cache). Pode ser chamada várias vezes. */
export function prepararPose(): Promise<Holistic> {
	holistic ??= (async () => {
		await carregarScript();
		// O arranque do WebGL falha de vez em quando em alguns browsers: uma segunda tentativa resolve.
		return criarHolistic().catch((err) => {
			console.warn('MediaPipe Holistic: primeira tentativa falhou, a tentar de novo.', err);
			return criarHolistic();
		});
	})().catch((err) => {
		console.error('MediaPipe Holistic não arrancou:', err);
		holistic = null;
		throw new PoseError(
			'Não foi possível preparar o reconhecimento. Verifique a ligação à internet e tente de novo.'
		);
	});
	return holistic;
}

function pontosDe(lista: Ponto[] | undefined, n: number, destino: number[]) {
	for (let i = 0; i < n; i++) destino.push(lista?.[i]?.x ?? 0, lista?.[i]?.y ?? 0);
}

async function processar(h: Holistic, imagem: Imagem, destino: number[]) {
	ultimo = null;
	let limite: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			h.send({ image: imagem }),
			new Promise((_, reject) => {
				limite = setTimeout(() => reject(new Error('sem resposta')), MAX_MS_FRAME);
			}),
		]);
	} catch (err) {
		console.error('MediaPipe Holistic deixou de responder:', err);
		holistic = null; // a próxima pesquisa cria um novo
		throw new PoseError(
			'O reconhecimento deixou de responder. Recarregue a página e tente de novo.'
		);
	} finally {
		clearTimeout(limite);
	}
	// Preenchido pelo onResults durante o send.
	const r = ultimo as Resultados | null;
	pontosDe(r?.poseLandmarks, N_CORPO, destino);
	pontosDe(r?.rightHandLandmarks, N_MAO, destino);
	pontosDe(r?.leftHandLandmarks, N_MAO, destino);
}

function proximoFrame(video: HTMLVideoElement) {
	return new Promise<void>((resolve) => {
		if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => resolve());
		else requestAnimationFrame(() => resolve());
	});
}

/**
 * Processa um frame da câmara antes da primeira gravação: o primeiro frame com uma pessoa também é
 * lento (o MediaPipe só então prepara os modelos das mãos e da cara).
 */
export async function aquecerPose(video: HTMLVideoElement) {
	const h = await prepararPose();
	await processar(h, video, []);
}

/** Pose ao vivo durante a gravação: processa cada frame novo da câmara, ao ritmo que conseguir. */
export class CapturaAoVivo {
	private pontos: number[] = [];
	private ativa = false;
	// parar() pode chegar antes de iniciar() acabar de preparar o MediaPipe.
	private parado = false;
	private ciclo: Promise<void> = Promise.resolve();
	// Acorda o ciclo ao parar: com o vídeo fora do ecrã, o browser deixa de dar frames novos.
	private acordar = () => {};
	private parada = new Promise<void>((resolve) => (this.acordar = resolve));

	constructor(private video: HTMLVideoElement) {}

	async iniciar() {
		const h = await prepararPose();
		if (this.parado) return;
		h.reset(); // cada gravação começa sem o seguimento da anterior
		this.pontos = [];
		this.ativa = true;
		this.ciclo = (async () => {
			while (this.ativa) {
				await Promise.race([proximoFrame(this.video), this.parada]);
				if (!this.ativa) break;
				await processar(h, this.video, this.pontos);
			}
		})();
	}

	/** Pára e devolve os pontos de todos os frames processados. */
	async parar(): Promise<Float32Array> {
		this.parado = true;
		this.ativa = false;
		this.acordar();
		await this.ciclo;
		return Float32Array.from(this.pontos);
	}
}

function esperar(alvo: HTMLVideoElement, evento: string, signal?: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const erro = () => reject(new PoseError('Não foi possível abrir este vídeo.'));
		const abortar = () => reject(new DOMException('Cancelado', 'AbortError'));
		alvo.addEventListener(evento, () => resolve(), { once: true });
		alvo.addEventListener('error', erro, { once: true });
		signal?.addEventListener('abort', abortar, { once: true });
	});
}

/** Pose de um vídeo carregado, percorrido frame a frame. `progresso` recebe valores de 0 a 1. */
export async function poseDeFicheiro(
	ficheiro: Blob,
	progresso: (fracao: number) => void,
	signal?: AbortSignal
): Promise<Float32Array> {
	const h = await prepararPose();
	const url = URL.createObjectURL(ficheiro);
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.preload = 'auto';
	try {
		const carregado = esperar(video, 'loadeddata', signal);
		video.src = url;
		await carregado;
		let duracao = video.duration;
		if (!Number.isFinite(duracao)) {
			// Vídeos gravados no browser (webm) às vezes não dizem a duração até se ir ao fim.
			const fim = esperar(video, 'seeked', signal);
			video.currentTime = 1e9;
			await fim;
			duracao = video.duration;
		}
		const n = Math.max(1, Math.floor(duracao * FPS_FICHEIRO));
		if (n > MAX_FRAMES)
			throw new PoseError('O vídeo é demasiado longo. Use um vídeo com até 30 segundos.');

		h.reset();
		const pontos: number[] = [];
		for (let i = 0; i < n; i++) {
			if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
			const procurado = esperar(video, 'seeked', signal);
			video.currentTime = Math.min((i + 0.5) / FPS_FICHEIRO, duracao);
			await procurado;
			await processar(h, video, pontos);
			progresso((i + 1) / n);
		}
		return Float32Array.from(pontos);
	} finally {
		video.removeAttribute('src');
		video.load();
		URL.revokeObjectURL(url);
	}
}
