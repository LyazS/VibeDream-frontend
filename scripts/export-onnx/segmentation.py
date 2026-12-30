"""SAM 2.1 and EdgeTAM graphs for the 1024px LightCut segmentation worker."""

from contextlib import ExitStack, contextmanager
from unittest.mock import patch

import timm
import torch
from graph import export_graph, tiled_attention
from sam2.build_sam import build_sam2
from torch import nn
from torch.nn import functional as F

CONFIGS = {
    "sam2.1-hiera-tiny": "sam2.1/sam2.1_hiera_t",
    "sam2.1-bplus": "sam2.1/sam2.1_hiera_b+",
    "edgetam": "edgetam",
}


def local_backbone(*args, **kwargs):
    # edgetam.pt already contains all RepViT weights. Avoid a second timm download.
    return timm.create_model(*args, **{**kwargs, "pretrained": False})


sdpa = F.scaled_dot_product_attention


def encoder_attention(q, k, v, **kwargs):
    if q.size(-2) >= 4096:
        return tiled_attention(q, k, v)
    return sdpa(q, k, v, **kwargs)


@contextmanager
def fixed_grid(model):
    trunk = model.image_encoder.trunk
    with ExitStack() as stack:
        stack.enter_context(patch.object(F, "scaled_dot_product_attention", encoder_attention))
        if hasattr(trunk, "_get_pos_embed"):
            # Hiera always has a 256x256 patch grid. Fold its bicubic resize
            # and tiling to avoid a dynamic-rank Tile in ONNX Runtime Web.
            pos = trunk._get_pos_embed((256, 256))
            stack.enter_context(patch.object(trunk, "_get_pos_embed", lambda hw: pos))
        yield


class Encoder(nn.Module):
    def __init__(self, model, tiny):
        super().__init__()
        self.model = model
        self.tiny = tiny

    def forward(self, image):
        fine, mid, raw = self.model.forward_image(image)["backbone_fpn"]
        if self.tiny:
            raw = raw + self.model.no_mem_embed.reshape(1, 256, 1, 1)
        return (
            raw.reshape(1, 256, 64, 64),
            fine.reshape(1, 32, 256, 256),
            mid.reshape(1, 64, 128, 128),
        )


class Decoder(nn.Module):
    def __init__(self, model, tiny):
        super().__init__()
        self.model = model
        self.tiny = tiny
        self.register_buffer("image_pe", model.sam_prompt_encoder.get_dense_pe())

    def forward(self, raw, fine, mid, points, labels, initial=None):
        model = self.model
        prompt = model.sam_prompt_encoder
        if self.tiny:
            # The video worker supplies the padding point itself.
            points = torch.cat([points, points.new_zeros((1, 1, 2))], dim=1)
            labels = torch.cat([labels, labels.new_full((1, 1), -1)], dim=1)
        else:
            raw = raw + initial * model.no_mem_embed.reshape(1, 256, 1, 1)

        # Use elementwise operations in place of the upstream boolean index writes.
        sparse = prompt.pe_layer._pe_encoding((points + 0.5) / model.image_size)
        ids = labels.unsqueeze(-1)
        sparse = torch.where(ids == -1, prompt.not_a_point_embed.weight, sparse)
        for label, embedding in enumerate(prompt.point_embeddings):
            sparse = sparse + (ids == label).float() * embedding.weight

        decoder = model.sam_mask_decoder
        masks, scores, tokens, presence = decoder.predict_masks(
            image_embeddings=raw,
            image_pe=self.image_pe,
            sparse_prompt_embeddings=sparse,
            dense_prompt_embeddings=prompt.no_mask_embed.weight.reshape(1, 256, 1, 1),
            repeat_image=False,
            high_res_features=[fine, mid],
        )
        if self.tiny:
            single, score = decoder._dynamic_multimask_via_stability(masks, scores)
            return masks[:, 1:], scores[:, 1:], single, score
        pointers = torch.where(
            presence.unsqueeze(-1) > 0, model.obj_ptr_proj(tokens), model.no_obj_ptr
        )
        return masks, scores, pointers, presence


def export_segmentation(name, checkpoint, dest):
    tiny = name == "sam2.1-hiera-tiny"
    with patch("sam2.modeling.backbones.timm.create_model", local_backbone):
        model = build_sam2(f"configs/{CONFIGS[name]}.yaml", str(checkpoint), device="cpu")
    prefix = name if tiny else f"mask-{name}-1024"
    image = torch.randn(1, 3, 1024, 1024)
    encoder = Encoder(model, tiny).eval()
    raw, fine, mid = encoder(image)
    features = ["image_embed", "high_res_0", "high_res_1"] if tiny else ["raw", "fine", "mid"]
    export_graph(
        dest / f"{prefix}-encoder.onnx",
        encoder,
        {"image": image},
        features,
        tracing=fixed_grid(model),
    )

    coords, ids = ("point", "point_labels") if tiny else ("points", "labels")

    def prompts(labels):
        if not tiny:
            labels = [*labels, -1]
        feeds = dict(zip(features, (raw, fine, mid)))
        feeds[coords] = torch.rand(1, len(labels), 2) * 1024
        feeds[ids] = torch.tensor([labels], dtype=torch.float32)
        if not tiny:
            feeds["initial"] = torch.ones(1)
        return feeds

    outputs = (
        ["multimask_masks", "multimask_iou", "single_masks", "single_iou"]
        if tiny
        else ["masks", "scores", "ptrs", "presence"]
    )
    export_graph(
        dest / f"{prefix}-decoder.onnx",
        Decoder(model, tiny),
        prompts([1]),
        outputs,
        dynamic={coords: {1: "point_count"}, ids: {1: "point_count"}},
        cases=[prompts([1, 0]), prompts([2, 3, 1])],
    )
    if not tiny:
        from video import export_video

        export_video(model, raw, dest, prefix)
