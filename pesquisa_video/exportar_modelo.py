#!/usr/bin/env python3
"""Exporta o que o servidor da pesquisa por vídeo precisa, a partir de prototipo_local/:

    modelo.onnx        só o encoder do grande_mao.pt, com o vetor já normalizado
                       entrada "x": (lote, 4, 64, 49) float32 -> saída "z": (lote, 256)
    dicionario.bin     os vetores dos gestos do dicionário, float32, (n_gestos, 256) por linhas
    dicionario.json    ids, nomes, vídeos e anotações de cada gesto, pela ordem de dicionario.bin

O pré-processamento (pilot.preprocess) fica de fora do modelo: é feito em TypeScript, antes.
No fim confirma que o ONNX dá os mesmos vetores que o PyTorch.

Volta a correr quando o modelo ou o dicionário mudarem:

    ~/.venv-pose/bin/python pesquisa_video/exportar_modelo.py [--saida pesquisa_video/assets]
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).resolve().parent))
from referencia import COLUNAS, FRAMES, PROTOTIPO, Motor  # noqa: E402


class Encoder(torch.nn.Module):
    """O encoder do modelo, com o vetor normalizado (é o `embed` de referencia.py).

    Repete o STGCN.forward do ASL-citizen-code, mas com a média final escrita como `mean`: o
    original usa avg_pool2d com o tamanho calculado na hora, que o exportador não aceita. Os
    pesos e as contas são os mesmos (a verificação no fim confirma-o)."""

    def __init__(self, modelo, canais, frames, nos):
        super().__init__()
        self.encoder = modelo.encoder
        self.c, self.t, self.v = canais, frames, nos

    def forward(self, x):
        enc, c, t, v = self.encoder, self.c, self.t, self.v
        x = x.permute(0, 3, 1, 2).reshape(-1, v * c, t)
        x = enc.data_bn(x)
        x = x.reshape(-1, v, c, t).permute(0, 2, 3, 1)
        for gcn, importance in zip(enc.st_gcn_networks, enc.edge_importance):
            x, _ = gcn(x, enc.A * importance)
        return F.normalize(x.mean(dim=(2, 3)), dim=1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--saida", type=Path, default=Path(__file__).resolve().parent / "assets")
    args = ap.parse_args()
    args.saida.mkdir(parents=True, exist_ok=True)

    print("A carregar o modelo e a calcular os vetores do dicionário...", flush=True)
    motor = Motor(PROTOTIPO)
    if not hasattr(motor.model, "encoder"):
        sys.exit("Este exportador só conhece a arquitetura 'stgcn' (um só encoder).")
    canais = 4 if motor.hn else 2

    encoder = Encoder(motor.model, canais, FRAMES, 49).eval()
    exemplo = torch.zeros(1, canais, FRAMES, 49)
    caminho = args.saida / "modelo.onnx"
    torch.onnx.export(
        encoder, exemplo, str(caminho), dynamo=False, opset_version=17,
        input_names=["x"], output_names=["z"], dynamic_axes={"x": {0: "lote"}, "z": {0: "lote"}},
    )

    # Verificação: o ONNX tem de dar os mesmos vetores que o PyTorch, nos gestos do dicionário.
    import onnxruntime as ort

    sessao = ort.InferenceSession(str(caminho), providers=["CPUExecutionProvider"])
    graw = np.load(PROTOTIPO / "poses_lgp.npz")
    amostra = [r["id"] for r in motor.dic[:200]]
    from pilot import preprocess

    x = np.stack([preprocess(graw[i], FRAMES, hand_norm=motor.hn) for i in amostra])
    z_onnx = np.concatenate([sessao.run(None, {"x": x[i:i + 50]})[0] for i in range(0, len(x), 50)])
    z_torch = motor.zg[:len(amostra)]
    erro = float(np.abs(z_onnx - z_torch).max())
    print(f"Diferença máxima ONNX vs PyTorch em {len(amostra)} gestos: {erro:.2e}")
    if erro > 1e-4:
        sys.exit("O ONNX não bate certo com o PyTorch.")

    motor.zg.astype("<f4").tofile(args.saida / "dicionario.bin")
    colunas = sorted({c for cs in COLUNAS.values() for c in cs})
    gestos = [{"id": int(r["id"]), "name": r["name"], "video": r["video"],
               **{c: [v for v in r[c].split(";") if v] for c in colunas}} for r in motor.dic]
    meta = {"dim": int(motor.zg.shape[1]), "frames": FRAMES, "canais": canais, "colunas": colunas, "gestos": gestos}
    (args.saida / "dicionario.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")

    for f in ("modelo.onnx", "dicionario.bin", "dicionario.json"):
        print(f"{f}: {(args.saida / f).stat().st_size / 1e6:.1f} MB")
    print(f"Exportado para {args.saida}: {len(gestos)} gestos.")


if __name__ == "__main__":
    main()
