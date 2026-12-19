#!/usr/bin/env python3
"""Gera os resultados esperados com que o Worker é testado (worker/test/paridade.ts).

Para uma amostra de gestos do dicionário, a partir das poses guardadas em poses_lgp.npz, guarda
em assets/referencia.json o que referencia.py calcula: o pré-processamento, o vetor, a proposta
e a lista completa: só com os propostos (a lista inicial), sem parâmetros e com várias correções.
Volta a correr depois de exportar_modelo.py.

    ~/.venv-pose/bin/python pesquisa_video/gerar_referencia.py [--n 40]
"""

import argparse
import json
import random
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from referencia import FRAMES, W_INICIAL, Motor, pilot, propostos_como_pedidos  # noqa: E402

ASSETS = Path(__file__).resolve().parent / "assets"


def grupos_do_dicionario(motor):
    """O pai de cada valor fino, deduzido do dicionário (em produção vem da tabela de parâmetros,
    pelo browser): o único grupo comum a todos os gestos com esse valor."""
    grupos = {}
    for fina, grupo in (("H", "HG"), ("L", "LR")):
        comuns = {}
        for gi, valores in enumerate(motor.conjuntos[fina]):
            for v in valores:
                comuns[v] = comuns.get(v, set(motor.conjuntos[grupo][gi])) & motor.conjuntos[grupo][gi]
        grupos.update({v: next(iter(c)) for v, c in comuns.items() if len(c) == 1 and v not in c})
    return grupos


def correcoes(motor, gi, proposta, rng):
    """Combinações de parâmetros para um gesto, com valores que existem no dicionário."""
    r = motor.dic[gi]
    outro = motor.dic[rng.randrange(len(motor.dic))]
    movs = sorted(motor.mascaras["M"])
    propostos = propostos_como_pedidos(proposta)
    casos = [
        propostos,  # a lista inicial
        {},  # tudo vazio: só a semelhança
        {k: v for k, v in propostos.items() if k != "configuracao"},  # configuração deixada vazia
        {**propostos, "movimento": rng.sample(movs, 2)},  # dois valores no mesmo parâmetro
        {"configuracao": [v for v in outro["HG"].split(";") if v][:1],  # valor de grupo
         "localizacao": [v for v in outro["L"].split(";") if v][:1]},  # valor fino, com grupo
        {"configuracao": [v for v in outro["H"].split(";") if v][:1],  # valor fino, com grupo
         "expressao": ["CO"], "orientacao": [v for v in r["O"].split(";") if v][:1]},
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
    todos_grupos = grupos_do_dicionario(motor)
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
            # Como o browser: só o grupo dos valores enviados.
            grupos = {v: todos_grupos[v] for vs in pedidos.values() for v in vs if v in todos_grupos}
            lista = motor.lista(cos, pedidos, proposta, grupos, W_INICIAL)
            caso["listas"].append({
                "parametros": pedidos,
                "grupos": grupos,
                "corrigidos": motor.corrigidos(pedidos, proposta),
                "ids": [g["id"] for g in lista],
                "pontuacao": [g["pontuacao"] for g in lista],
            })
        casos.append(caso)

    destino = ASSETS / "referencia.json"
    destino.write_text(json.dumps({"w": W_INICIAL, "casos": casos}), encoding="utf-8")
    print(f"Escrito {destino}: {len(casos)} gestos, {destino.stat().st_size / 1e6:.1f} MB.")


if __name__ == "__main__":
    main()
