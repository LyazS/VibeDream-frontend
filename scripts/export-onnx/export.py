"""Rebuild the LightCut browser models from pinned upstream code and local checkpoints."""

import argparse
import hashlib
import subprocess
import sys
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory

import torch

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".onnx-export.local"
SOURCES = {
    "wtg1/TGTrack": (
        "929966b81e911ce0f3fc32f2acc0dba836873d27",
        "a0097e022db0613aab75c92b848c630689cf2cd88777ea527c792478dfd8d3c2",
    ),
    "openai/CLIP": (
        "a1d071733d7111c9c014f024669f959182114e33",
        "d8777f02a0e61f9383f0ac4aec4f3b3655fa22c39763f37ff6afbfa7d2e29692",
    ),
    "facebookresearch/EdgeTAM": (
        "7711e012a30a2402c4eaab637bdb00a521302c91",
        "9449e738d35a41d978989874532aee0b79d2ba14400d9ca0a8de3abeddc0d22e",
    ),
}
TGTRACK = "wwwttt1127/TGTrack/resolve/main/checkpoints/train/tgtrack"
CHECKPOINTS = {
    "tgtrack-s224": (
        "tracking",
        TGTRACK,
        "tgtrack_s224/TGTrack_ep0180.pth.tar",
        "eb0cb1f638367e34a9c1b1ebb04ee8fb54d8e36141ee6a1b2b087cfc78f69664",
    ),
    "tgtrack-b384": (
        "tracking",
        TGTRACK,
        "tgtrack_b384/TGTrack_ep0180.pth.tar",
        "0b81ae507edc3c3e572fbb1b79362bbb2805cdc76521d444fa4f5f9dd78cad39",
    ),
    "sam2.1-hiera-tiny": (
        "tracking",
        "facebook/sam2.1-hiera-tiny/resolve/main",
        "sam2.1_hiera_tiny.pt",
        "7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69",
    ),
    "edgetam": (
        "segmentation",
        "facebook/EdgeTAM/resolve/main",
        "edgetam.pt",
        "ed2d4850b8792c239689b043c47046ec239b6e808a3d9b6ae676c803fd8780df",
    ),
    "sam2.1-bplus": (
        "segmentation",
        "facebook/sam2.1-hiera-base-plus/resolve/main",
        "sam2.1_hiera_base_plus.pt",
        "a2345aede8715ab1d5d31b4a509fb160c5a4af1970f199d9054ccfb746c004c5",
    ),
}


def check(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"SHA-256 mismatch: {path}")


def download(url, path, digest):
    with TemporaryDirectory(dir=WORK) as temp:
        part = Path(temp, "download")
        subprocess.run(["curl", "-fL", "--retry", "3", "-o", part, url], check=True)
        check(part, digest)
        path.parent.mkdir(parents=True, exist_ok=True)
        part.replace(path)


def source(repo):
    revision, digest = SOURCES[repo]
    name = repo.split("/")[-1]
    directory = WORK / f"{name}-{revision}"
    if not directory.is_dir():
        with TemporaryDirectory(dir=WORK) as temp:
            archive = Path(temp, "source.tar.gz")
            url = f"https://codeload.github.com/{repo}/tar.gz/{revision}"
            download(url, archive, digest)
            with tarfile.open(archive) as tar:
                tar.extractall(temp, filter="data")
            (Path(temp) / directory.name).rename(directory)
    sys.path.insert(0, str(directory))
    return directory


@torch.no_grad()
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=list(CHECKPOINTS), action="append")
    parser.add_argument(
        "--download", action="store_true", help="fetch missing checkpoints from Hugging Face"
    )
    args = parser.parse_args()
    torch.set_num_threads(4)
    WORK.mkdir(exist_ok=True)
    for model in args.model or CHECKPOINTS:
        torch.manual_seed(0)
        group, remote, filename, digest = CHECKPOINTS[model]
        destination = ROOT / "model-sources" / group
        checkpoint = destination / "upstream.local" / filename
        print("Checking", checkpoint)
        if checkpoint.exists():
            check(checkpoint, digest)
        elif args.download:
            download(
                f"https://huggingface.co/{remote}/{filename}?download=true", checkpoint, digest
            )
        else:
            parser.error(f"Missing {checkpoint}. Use --download to fetch official weights.")
        # Publish only after every graph of this checkpoint passes inference.
        with TemporaryDirectory(dir=WORK) as temp:
            if model.startswith("tgtrack-"):
                source("openai/CLIP")
                tg = source("wtg1/TGTrack")
                from tracker import export_tracker

                export_tracker(model, checkpoint, tg, Path(temp))
            else:
                source("facebookresearch/EdgeTAM")
                from segmentation import export_segmentation

                export_segmentation(model, checkpoint, Path(temp))
            for graph in Path(temp).glob("*.onnx"):
                graph.replace(destination / graph.name)


if __name__ == "__main__":
    main()
