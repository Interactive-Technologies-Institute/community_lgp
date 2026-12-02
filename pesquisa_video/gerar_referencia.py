#!/usr/bin/env python3
"""Gera os resultados esperados com que o Worker é testado (worker/test/paridade.ts).

Para uma amostra de gestos do dicionário, a partir das poses guardadas em poses_lgp.npz, guarda
em assets/referencia.json o que referencia.py calcula: o pré-processamento, o vetor, a proposta
e a lista completa, sem correções e com várias correções. Volta a correr depois de
exportar_modelo.py.

    ~/.venv-pose/bin/python pesquisa_video/gerar_referencia.py [--n 40]
"""

import argparse
import json
import random
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from referencia import FRAMES, W_INICIAL, Motor, pilot  # noqa: E402

ASSETS = Path(__file__).resolve().parent / "assets"


def correcoes(motor, gi, proposta, rng):
    """Combinações de correções para um gesto, com valores que existem no dicionário."""
    r = motor.dic[gi]
    outro = motor.dic[rng.randrange(len(motor.dic))]
    movs = sorted(motor.mascaras["M"])
    casos = [
        {},  # sem correções
        {"configuracao": [proposta["configuracao"]]} if proposta["configuracao"] else {},  # só o proposto: não conta
        {"movimento": rng.sample(movs, 2)},  # dois valores no mesmo parâmetro
        {"configuracao": [v for v in outro["HG"].split(";") if v][:1],  # valor de grupo
         "localizacao": [v for v in outro["L"].split(";") if v][:1]},  # valor fino
        {"expressao": ["CO"], "orientacao": [v for v in r["O"].split(";") if v][:1]},
    ]
    return [{k: v for k, v in c.items() if v} for c in casos]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--semente", type=int, default=3)
    args = ap.parse_args()

    print("A carregar o modelo...", flush=True)
    motor = Motor()
    rng = random.Random(args.semente)
    escolhidos = rng.sample(range(len(motor.dic)), args.n)
    casos = []
    for k, gi in enumerate(escolhidos):
        sid = motor.dic[gi]["id"]
        pontos = motor.graw[sid].astype(np.float32)
        cos = motor.semelhancas(pontos)
        proposta = motor.proposta(cos)
        caso = {
            "id": int(sid),
            "frames": int(pontos.shape[0]),
            "pontos": pontos.ravel().tolist(),
            "vetor": motor.embed([pontos])[0].tolist(),
            "propostos": proposta,
            "listas": [],
        }
        if k < 8:  # o pré-processamento completo só em alguns, para o ficheiro não crescer demais
            caso["x"] = pilot.preprocess(pontos, FRAMES, hand_norm=motor.hn).ravel().tolist()
        for pedidos in correcoes(motor, gi, proposta, rng):
            corrigidos = motor.corrigidos(pedidos, proposta)
            lista = motor.lista(cos, corrigidos, W_INICIAL)
            caso["listas"].append({
                "parametros": pedidos,
                "corrigidos": corrigidos,
                "ids": [g["id"] for g in lista],
                "pontuacao": [g["pontuacao"] for g in lista],
            })
        casos.append(caso)

    destino = ASSETS / "referencia.json"
    destino.write_text(json.dumps({"w": W_INICIAL, "casos": casos}), encoding="utf-8")
    print(f"Escrito {destino}: {len(casos)} gestos, {destino.stat().st_size / 1e6:.1f} MB.")


if __name__ == "__main__":
    main()
