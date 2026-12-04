"""
YOLOX-Tiny v3 fine-tune: warm-starts from YOLOX_outputs/luck_tiny/best_ckpt.pth in L1 refinement mode
while PRESERVING exact 360° rotational invariance via lossless 90°×k rotations + horizontal flip (full D4 symmetry)
and HSV jitter (including on negative images).

Train (from repo root):
  $env:PYTHONPATH="training/third_party/YOLOX"; $env:TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD="1"
  python training/third_party/YOLOX/tools/train.py -f training/yolox_exp_v3.py -d 1 -b 16 --fp16 -c training/YOLOX_outputs/luck_tiny/best_ckpt.pth
"""
import importlib.util
import random
from pathlib import Path

import cv2
import numpy as np
from yolox.data.data_augment import TrainTransform, augment_hsv

ROOT = Path(__file__).resolve().parent


def _load_base():
    spec = importlib.util.spec_from_file_location("yolox_exp_base", ROOT / "yolox_exp.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.Exp


BaseLuckExp = _load_base()


def rotate_90k(image: np.ndarray, boxes: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray]:
    """Lossless k×90° clockwise rotation of image (H,W,C) and pixel [x1,y1,x2,y2] boxes."""
    if k == 0:
        return image, boxes
    h, w = image.shape[:2]
    b = boxes.copy()
    if k == 1:
        rot = cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
        if len(b):
            x1, y1, x2, y2 = b[:, 0].copy(), b[:, 1].copy(), b[:, 2].copy(), b[:, 3].copy()
            b[:, 0], b[:, 1], b[:, 2], b[:, 3] = h - y2, x1, h - y1, x2
        return rot, b
    if k == 2:
        rot = cv2.rotate(image, cv2.ROTATE_180)
        if len(b):
            x1, y1, x2, y2 = b[:, 0].copy(), b[:, 1].copy(), b[:, 2].copy(), b[:, 3].copy()
            b[:, 0], b[:, 1], b[:, 2], b[:, 3] = w - x2, h - y2, w - x1, h - y1
        return rot, b
    rot = cv2.rotate(image, cv2.ROTATE_90_COUNTERCLOCKWISE)
    if len(b):
        x1, y1, x2, y2 = b[:, 0].copy(), b[:, 1].copy(), b[:, 2].copy(), b[:, 3].copy()
        b[:, 0], b[:, 1], b[:, 2], b[:, 3] = y1, w - x2, y2, w - x1
    return rot, b


class RotateTrainTransform(TrainTransform):
    """Exact 90°×k rotation + HSV (even on empty negative photos) before TrainTransform's flip & resize."""

    def __call__(self, image, targets, input_dim):
        k = random.randint(0, 3)
        if k != 0:
            if len(targets) > 0:
                targets = targets.copy()
                image, targets[:, :4] = rotate_90k(image, targets[:, :4], k)
            else:
                image, _ = rotate_90k(image, np.empty((0, 4), dtype=np.float32), k)
        if len(targets) == 0 and random.random() < self.hsv_prob:
            image = image.copy()
            augment_hsv(image)
        return super().__call__(image, targets, input_dim)


class Exp(BaseLuckExp):
    def __init__(self):
        super().__init__()
        self.exp_name = "luck_tiny_v3"
        self.scheduler = "warmcos"
        self.basic_lr_per_img = 0.001 / 64.0
        self.max_epoch = 12
        self.no_aug_epochs = 12
        self.warmup_epochs = 1
        self.eval_interval = 1
        self.data_num_workers = 6

    def get_dataset(self, cache: bool = False, cache_type: str = "ram"):
        from yolox.data import COCODataset

        return COCODataset(
            data_dir=self.data_dir,
            json_file=self.train_ann,
            img_size=self.input_size,
            preproc=RotateTrainTransform(
                max_labels=50,
                flip_prob=self.flip_prob,
                hsv_prob=self.hsv_prob,
            ),
            cache=cache,
            cache_type=cache_type,
        )

    def get_data_loader(self, batch_size, is_distributed, no_aug=False, cache_img: str = None):
        loader = super().get_data_loader(batch_size, is_distributed, no_aug=no_aug, cache_img=cache_img)
        self.dataset.preproc = RotateTrainTransform(
            max_labels=120,
            flip_prob=self.flip_prob,
            hsv_prob=self.hsv_prob,
        )
        return loader
