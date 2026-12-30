"""The video worker stores only an anchor and the most recent frame."""

from contextlib import contextmanager
from unittest.mock import patch

import torch
from graph import export_graph, tiled_attention
from sam2.modeling.sam.transformer import RoPEAttention, RoPEAttentionv2
from sam2.modeling.sam2_utils import get_1d_sine_pe
from torch import nn
from torch.nn import functional as F


def sequence(x):
    # EdgeTAM already flattened the grid and prepended 256 global tokens.
    return x.transpose(0, 1) if x.ndim == 3 else x.flatten(2).permute(2, 0, 1)


class Memory(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def encode(self, raw, mask, initial, presence=None):
        logits = F.interpolate(mask, size=(1024, 1024), mode="bilinear", align_corners=False)
        # Upstream binarizes point-prompted frames, with a soft sigmoid thereafter.
        # Saturate the sigmoid on the first frame so the choice stays a graph input.
        hard = torch.where(logits > 0, 100.0, -100.0)
        logits = torch.where(initial > 0, hard, logits)
        features, pos = self.model._encode_new_memory(
            [sequence(raw)], [(64, 64)], logits, presence, is_mask_from_pts=False
        )
        return sequence(features), sequence(pos[0])

    def forward(self, raw, mask, initial, presence=None):
        return self.encode(raw, mask, initial, presence)[0]


class Attention(nn.Module):
    def __init__(self, model, image_pos, memory_pos):
        super().__init__()
        self.model = model
        self.register_buffer("image_pos", image_pos)
        self.register_buffer("anchor_pos", memory_pos + model.maskmem_tpos_enc[-1])
        self.register_buffer("previous_pos", memory_pos + model.maskmem_tpos_enc[0])

    def forward(self, raw, anchor, previous, pointers, age):
        # At age 1 both slots are the same frame. Giving the copies identical
        # positions is equivalent to attending to a single anchor.
        previous_pos = torch.where(age > 1, self.previous_pos, self.anchor_pos)
        pointer_pos = pointers.new_zeros((8, 1, 64))
        if self.model.add_tpos_enc_to_obj_ptrs:
            distances = torch.cat([age, torch.ones_like(age)])
            time = get_1d_sine_pe(distances / (self.model.max_obj_ptrs_in_encoder - 1), dim=256)
            pointer_pos = self.model.obj_ptr_tpos_proj(time).repeat_interleave(4, dim=0)[:, None]
        out = self.model.memory_attention(
            curr=sequence(raw),
            curr_pos=self.image_pos,
            memory=torch.cat([anchor, previous, pointers.reshape(8, 1, 64)]),
            memory_pos=torch.cat([self.anchor_pos, previous_pos, pointer_pos]),
            num_obj_ptr_tokens=8,
            num_spatial_mem=2,
        )
        return out.permute(1, 2, 0).reshape(1, 256, 64, 64)


def rotate(x, cos, sin):
    # Real-valued pairwise rotation, equivalent to the upstream complex multiply.
    even, odd = x[..., 0::2], x[..., 1::2]
    return torch.stack([even * cos - odd * sin, even * sin + odd * cos], dim=-1).flatten(-2)


def real_attention(layer, q, k, v, num_k_exclude_rope=0, rope_k_repeat=-1):
    q = layer._separate_heads(layer.q_proj(q), layer.num_heads)
    k = layer._separate_heads(layer.k_proj(k), layer.num_heads)
    v = layer._separate_heads(layer.v_proj(v), layer.num_heads)
    q = rotate(q, layer.q_cos, layer.q_sin)
    if num_k_exclude_rope:
        # Rotate both frames with the same table, excluding the pointer tokens.
        spatial = k[:, :, :-num_k_exclude_rope].reshape(2, -1, 256)
        spatial = rotate(spatial, layer.k_cos, layer.k_sin)
        k = torch.cat([spatial.reshape(1, 1, -1, 256), k[:, :, -num_k_exclude_rope:]], dim=2)
    else:
        k = rotate(k, layer.q_cos, layer.q_sin)
    return layer.out_proj(layer._recombine_heads(tiled_attention(q, k, v)))


@contextmanager
def real_rotations(attention):
    for layer in attention.modules():
        if not isinstance(layer, (RoPEAttention, RoPEAttentionv2)):
            continue
        query = layer.compute_cis(end_x=64, end_y=64)
        key = query
        if isinstance(layer, RoPEAttentionv2):
            # Each EdgeTAM frame holds 256 unrotated latents then a 16x16 grid.
            key = torch.cat([torch.ones_like(layer.freqs_cis_k), layer.freqs_cis_k])
        for name, freqs in (("q", query), ("k", key)):
            layer.register_buffer(name + "_cos", freqs.real.contiguous())
            layer.register_buffer(name + "_sin", freqs.imag.contiguous())
    # Restore native complex RoPE and attention for the numerical comparison.
    with (
        patch.object(RoPEAttention, "forward", real_attention),
        patch.object(RoPEAttentionv2, "forward", real_attention),
    ):
        yield


def export_video(model, raw, dest, prefix):
    memory = Memory(model).eval()
    feeds = {"raw": raw, "mask": torch.randn(1, 1, 256, 256), "initial": torch.ones(1)}
    if model.no_obj_embed_spatial is not None:
        feeds["presence"] = torch.ones(1, 1)
    propagated = {**feeds, "initial": torch.zeros(1)}
    if "presence" in feeds:
        propagated["presence"] = -feeds["presence"]
    anchor, pos = memory.encode(**feeds)
    export_graph(dest / f"{prefix}-memory.onnx", memory, feeds, ["memory"], cases=[propagated])
    image_pos = sequence(model.image_encoder.neck.position_encoding(raw))
    attention = Attention(model, image_pos, pos)
    pointer = torch.randn(1, 256)
    first = {
        "raw": raw,
        "anchor": anchor,
        "previous": anchor,
        "pointers": pointer.repeat(2, 1),
        "age": torch.ones(1),
    }
    later = {
        "raw": raw,
        "anchor": anchor,
        "previous": memory(**propagated),
        "pointers": torch.randn(2, 256),
        "age": torch.tensor([7.0]),
    }
    export_graph(
        dest / f"{prefix}-attention.onnx",
        attention,
        first,
        ["conditioned"],
        cases=[later],
        tracing=real_rotations(model.memory_attention),
    )
