"""Implementação de referência da pesquisa por vídeo, em Python.

Não corre em produção: em produção a pesquisa é feita pelo Worker (worker/src/nucleo.ts). Serve
para exportar o modelo e o dicionário (exportar_modelo.py) e para gerar os resultados esperados
com que o Worker é testado (gerar_referencia.py).

O pré-processamento, o modelo e a extração vêm de prototipo_local/ (pilot.py, extract_pose.py),
sem alterações. A expressão facial de cada gesto vem de lgp_expressoes.csv (criado com
exportar_expressoes.mjs).
"""

import csv
import os
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

PROTOTIPO = Path(os.environ.get("PROTOTIPO_LOCAL", Path(__file__).resolve().parent.parent / "prototipo_local"))
sys.path.insert(0, str(PROTOTIPO))
sys.path.insert(0, str(PROTOTIPO / "ASL-citizen-code" / "ST-GCN"))
import pilot  # noqa: E402
from architecture.st_gcn import STGCN  # noqa: E402

# Os parâmetros que o voto propõe -> coluna votada.
PARAMETROS = {"configuracao": "HG", "localizacao": "LR", "movimento": "M"}
# Parâmetro -> colunas onde um valor escolhido pode estar, do grupo para o valor fino.
COLUNAS = {"configuracao": ("HG", "H"), "localizacao": ("LR", "L"), "orientacao": ("O",),
           "movimento": ("M",), "expressao": ("E",)}
FRAMES = 64  # o valor por omissão de lgp_pesquisa.py; o checkpoint não o guarda
TOP_VOTO = 10
W_INICIAL = 0.3
# Os mesmos pesos e notas da pesquisa só por parâmetros (get_closest_signs, no Supabase).
PESOS = {"configuracao": 100, "localizacao": 90, "movimento": 80, "orientacao": 70, "expressao": 60}
NOTA_EXATA = 5  # o gesto tem o valor
NOTA_APARENTADA = 3  # o gesto tem um valor do mesmo grupo
REFORCO = 2  # um valor escolhido pela pessoa pesa o dobro de um proposto


def read_csv(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def propor(cos, conjuntos, top=TOP_VOTO):
    """Voto dos `top` primeiros, com peso 1/posição. `conjuntos`: as anotações de cada gesto
    numa coluna. Os empates ficam para o valor que chegou primeiro à contagem."""
    votes = Counter()
    for rank, gi in enumerate(np.argsort(-cos, kind="stable")[:top]):
        for v in sorted(conjuntos[gi]):
            votes[v] += 1 / (rank + 1)
    return votes.most_common(1)[0][0] if votes else None


def pontuar(cos, termos, w):
    """(1 - w) * z(semelhança) + w * fração dos parâmetros. `termos`: pares (nota, peso), com a
    nota de cada gesto (0, 3 ou 5). A fração é a soma de peso x nota a dividir pelo máximo
    possível (todos com nota 5); sem parâmetros, é 0."""
    z = pilot.zscore(cos[None])[0]
    maximo = sum(peso * NOTA_EXATA for _, peso in termos)
    frac = sum(peso * nota for nota, peso in termos) / maximo if maximo else np.zeros_like(z)
    return (1 - w) * z + w * frac


def propostos_como_pedidos(proposta):
    return {nome: [v] for nome, v in proposta.items() if v}


class Motor:
    """O modelo e os vetores dos gestos do dicionário."""

    def __init__(self, prototipo=PROTOTIPO):
        graw = np.load(prototipo / "poses_lgp.npz")
        self.dic = [r for r in read_csv(prototipo / "lgp_dicionario.csv") if r["id"] in graw.files]
        ficheiro_expressoes = prototipo / "lgp_expressoes.csv"
        if not ficheiro_expressoes.exists():
            sys.exit(f"Não encontro {ficheiro_expressoes}. Corre: node pesquisa_video/exportar_expressoes.mjs")
        expressoes = {r["id"]: r["E"] for r in read_csv(ficheiro_expressoes)}
        for r in self.dic:
            r["E"] = expressoes.get(r["id"], "")

        state, cfg = pilot.load_checkpoint(prototipo / "grande_mao.pt")
        n_cls = state["cls.weight"].shape[0]
        phon = {p: state[f"phon.{p}.weight"].shape[0] for p in pilot.PARAMS}
        self.model = pilot.make_model(STGCN, cfg.get("arch", "stgcn"), n_cls, phon, 4 if cfg.get("hand_norm") else 2)
        self.model.load_state_dict(state)
        self.model.eval()
        self.hn = cfg.get("hand_norm", False)

        self.graw = graw
        self.zg = self.embed([graw[r["id"]] for r in self.dic])
        self.conjuntos = {col: [set(v for v in r[col].split(";") if v) for r in self.dic]
                          for cols in COLUNAS.values() for col in cols}
        self.mascaras = {col: {v: np.array([v in s for s in conj]) for v in sorted({v for s in conj for v in s})}
                         for col, conj in self.conjuntos.items()}

    @torch.no_grad()
    def embed(self, arrs):
        x = np.stack([pilot.preprocess(a, FRAMES, hand_norm=self.hn) for a in arrs])
        return torch.cat([F.normalize(self.model(torch.from_numpy(x[i:i + 64]))[0], dim=1)
                          for i in range(0, len(x), 64)]).numpy()

    def semelhancas(self, keypoints):
        return (self.embed([keypoints[:, :75].astype(np.float32)]) @ self.zg.T)[0]

    def proposta(self, cos):
        return {nome: propor(cos, self.conjuntos[col]) for nome, col in PARAMETROS.items()}

    def corrigidos(self, pedidos, proposta):
        """Só contam os parâmetros que a pessoa mudou ou preencheu: deixar só o valor proposto, ou
        não deixar nenhum, não é uma correção."""
        return {nome: sorted(set(valores)) for nome, valores in pedidos.items()
                if valores and set(valores) != {proposta.get(nome)}}

    def valor_valido(self, nome, valor):
        return nome in COLUNAS and any(valor in self.mascaras[col] for col in COLUNAS[nome])

    def nota(self, nome, valor, grupo=None):
        """5 se o gesto tem o valor; 3 se tem algum valor do mesmo grupo; 0 se não. Só a
        configuração (HG/H) e a localização (LR/L) têm grupos; `grupo` é o pai do valor na tabela
        de parâmetros (sem pai, o próprio valor)."""
        cols = COLUNAS[nome]
        vazio = np.zeros(len(self.dic), dtype=bool)
        exata = self.mascaras[cols[-1]].get(valor, vazio)
        aparentada = self.mascaras[cols[0]].get(grupo or valor, vazio) if len(cols) > 1 else vazio
        return np.where(exata, NOTA_EXATA, np.where(aparentada, NOTA_APARENTADA, 0)).astype(np.float64)

    def termos(self, pedidos, proposta, grupos=None):
        grupos = grupos or {}
        return [(self.nota(nome, v, grupos.get(v)), PESOS[nome] * (1 if v == proposta.get(nome) else REFORCO))
                for nome, valores in pedidos.items() for v in sorted(set(valores))]

    def lista(self, cos, pedidos, proposta, grupos, w):
        pont = pontuar(cos, self.termos(pedidos, proposta, grupos), w)
        ordem = np.argsort(-pont, kind="stable")
        return [{"id": int(self.dic[g]["id"]), "name": self.dic[g]["name"], "video": self.dic[g]["video"],
                 "semelhanca": round(float(cos[g]), 4), "pontuacao": round(float(pont[g]), 4)} for g in ordem]
