"""Check the exact worker feeds and compare ONNX Runtime with eager PyTorch."""

from contextlib import nullcontext

import numpy as np
import onnx
import onnxruntime as ort
import torch


def tiled_attention(q, k, v):
    # Limit the size of a single WebGPU logits buffer. Each row sees all keys.
    keys = k.transpose(-1, -2)
    scale = int(q.shape[-1]) ** -0.5
    # Split and Concat bind every input/output in one shader. Two levels
    # keep the fan-out below the WebGPU limit even on 8-binding devices.
    groups = []
    for group in q.chunk(4, dim=-2):
        parts = []
        for query in group.chunk(2, dim=-2):
            weights = torch.softmax((query * scale) @ keys, dim=-1)
            parts.append(weights @ v)
        groups.append(torch.cat(parts, dim=-2))
    return torch.cat(groups, dim=-2)


def export_graph(path, module, feeds, outputs, *, dynamic=None, cases=(), tracing=None):
    print("Exporting", path.name)
    module.eval()
    with tracing if tracing is not None else nullcontext():
        torch.onnx.export(
            module,
            tuple(feeds.values()),
            str(path),
            input_names=list(feeds),
            output_names=outputs,
            opset_version=17,
            dynamo=False,
            dynamic_axes=dynamic,
        )
    onnx.checker.check_model(str(path))
    graph = onnx.load(str(path)).graph
    for node in graph.node:
        if node.op_type in {"Split", "Concat"} and len(node.input) + len(node.output) > 8:
            raise ValueError(f"{node.name} exceeds the WebGPU storage buffer budget")
    del graph
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    if [i.name for i in session.get_inputs()] != list(feeds):
        raise ValueError(f"Wrong graph inputs: {session.get_inputs()}")
    for inputs in (feeds, *cases):
        expected = module(*inputs.values())
        if isinstance(expected, torch.Tensor):
            expected = (expected,)
        actual = session.run(outputs, {k: v.numpy() for k, v in inputs.items()})
        for name, original, result in zip(outputs, expected, actual, strict=True):
            reference = original.numpy()
            if result.shape != reference.shape or result.dtype != np.float32:
                raise ValueError(f"{name}: {result.shape} {result.dtype} vs {reference.shape}")
            if not np.isfinite(reference).all() or not np.isfinite(result).all():
                raise ValueError(f"{name}: non-finite output")
            error = np.abs(result - reference)
            print(f"  {name} {result.shape} max abs error {error.max():.3g}")
            np.testing.assert_allclose(result, reference, atol=0.002, rtol=0.001, equal_nan=False)
