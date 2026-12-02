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


def pontuar(cos, mascaras, w):
    """(1 - w) * z(semelhança) + w * média, pelos parâmetros corrigidos, de quanto o gesto bate em
    cada um. `mascaras`: um vetor por parâmetro corrigido, com valores entre 0 e 1."""
    z = pilot.zscore(cos[None])[0]
    frac = np.mean(mascaras, axis=0) if len(mascaras) else np.zeros_like(z)
    return (1 - w) * z + w * frac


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

    def mascara(self, nome, valores):
        """Fração dos valores escolhidos que o gesto tem: com dois movimentos escolhidos, um gesto
        com os dois vale 1 e um gesto com um só vale 0.5. Um valor de grupo vale para o grupo todo;
        um valor fino só para os gestos com esse valor."""
        return np.mean([self.mascaras[next(c for c in COLUNAS[nome] if v in self.mascaras[c])][v]
                        for v in valores], axis=0)

    def lista(self, cos, corrigidos, w):
        pont = pontuar(cos, [self.mascara(nome, valores) for nome, valores in corrigidos.items()], w)
        ordem = np.argsort(-pont, kind="stable")
        return [{"id": int(self.dic[g]["id"]), "name": self.dic[g]["name"], "video": self.dic[g]["video"],
                 "semelhanca": round(float(cos[g]), 4), "pontuacao": round(float(pont[g]), 4)} for g in ordem]
