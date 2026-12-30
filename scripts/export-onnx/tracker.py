"""TGTrack single-object RGB inference with the same five templates as SubjectTracker."""

import importlib

import torch
from easydict import EasyDict
from graph import export_graph
from lib.config.tgtrack import config
from lib.models.tgtrack import build_tgtrack
from lib.test.utils.hann import hann2d


class TrainingMetadata:
    """Inert placeholder for the training-only settings and statistics."""


def load_weights(checkpoint):
    metadata = [
        "settings.Settings",
        "local.EnvironmentSettings",
        "stats.StatValue",
        "stats.AverageMeter",
    ]
    allowed = [(TrainingMetadata, "lib.train.admin." + name) for name in metadata]
    with torch.serialization.safe_globals([EasyDict, *allowed]):
        return torch.load(checkpoint, weights_only=True, map_location="cpu", mmap=True)["net"]


class Tracker(torch.nn.Module):
    def __init__(self, network):
        super().__init__()
        # The official no-language path encodes 77 zeros once at initialization.
        text = network.forward_textencoder(torch.zeros(1, 77, dtype=torch.long))
        self.register_buffer("text", text)
        self.register_buffer("window", hann2d(torch.tensor([network.fx_sz] * 2)))
        network.text_encoder = network.generative_decoder = None
        self.network = network

    def forward(self, templates, search):
        # Neither checkpoint uses per-template annotations for token embeddings.
        annotations = [templates.new_zeros((1, 4))] * 5
        features = self.network.forward_encoder(
            templates.unbind(1), [search], annotations, None, self.text, None
        )
        out = self.network.forward_decoder(features)
        return self.network.decoder.cal_bbox(
            out["score_map"] * self.window, out["size_map"], out["offset_map"], return_score=True
        )


def export_tracker(name, checkpoint, source, dest):
    # Upstream mutates a module-global config, reset it between the two tiers.
    importlib.reload(config)
    config.update_config_from_file(
        source / "experiments/tgtrack" / (name.replace("-", "_") + ".yaml")
    )
    cfg = config.cfg
    encoder = cfg.MODEL.ENCODER
    if encoder.TOKEN_TYPE_INDICATE or encoder.TASK_INDICATE or not cfg.TEST.WINDOW:
        raise ValueError("Unsupported TGTrack configuration")
    weights = load_weights(checkpoint)
    prefix = "text_encoder.clip."
    clip = {k[len(prefix) :]: v for k, v in weights.items() if k.startswith(prefix)}
    net = build_tgtrack(cfg, training=False, clip_state=clip)
    net.load_state_dict(weights, strict=True)
    tracker = Tracker(net.eval())
    del weights, clip
    z, x = cfg.TEST.TEMPLATE_SIZE, cfg.TEST.SEARCH_SIZE
    feeds = {
        "templates": torch.randn(1, 5, 3, z, z).repeat(1, 1, 2, 1, 1),
        "search": torch.randn(1, 3, x, x).repeat(1, 2, 1, 1),
    }
    export_graph(dest / f"{name}.onnx", tracker, feeds, ["box", "score"])
