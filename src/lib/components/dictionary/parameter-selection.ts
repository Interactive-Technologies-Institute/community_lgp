// Escolher um valor de um parâmetro, igual no menu e nas candidatas da câmara.
import type { Parameter } from '@/types/types';

/**
 * Devolve a nova seleção depois de escolher `p` (sem nunca o desselecionar).
 * - Com `replaceId` (o tile que abriu o menu ou a câmara): `p` substitui esse valor.
 * - Sem `replaceId`: enquanto só o valor proposto estiver selecionado neste separador,
 *   `p` substitui-o; caso contrário, acrescenta-se.
 */
export function escolherValor(
	selecionados: number[],
	p: Parameter,
	idsDoSeparador: number[],
	proposedIds: number[],
	replaceId: number | null
): number[] {
	if (replaceId !== null) {
		if (p.id === replaceId) return selecionados;
		return [...selecionados.filter((id) => id !== replaceId && id !== p.id), p.id];
	}
	if (selecionados.includes(p.id)) return selecionados;
	const noSeparador = idsDoSeparador.filter((id) => selecionados.includes(id));
	const substituido =
		noSeparador.length === 1 && proposedIds.includes(noSeparador[0]) ? noSeparador[0] : null;
	return [...selecionados.filter((id) => id !== substituido), p.id];
}
