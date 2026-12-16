"""Best-effort local image analysis for text-only model fallbacks.

Pillow and pytesseract are optional.  The public helpers return an empty
fragment when the packaged runtime does not provide them, so image attachment
and Rich Read paths never become dependent on a second vision service.
"""

from __future__ import annotations

import base64
import colorsys
import io
import logging
import shutil
from typing import Any

logger = logging.getLogger(__name__)

try:
    from PIL import Image as _PILImage
except ImportError:
    _PILImage = None  # type: ignore[assignment]

try:
    import pytesseract as _pytesseract
except ImportError:
    _pytesseract = None  # type: ignore[assignment]


def _hue_name(hue: float) -> str:
    if hue < 15 or hue >= 345:
        return "red"
    if hue < 40:
        return "orange"
    if hue < 70:
        return "yellow"
    if hue < 160:
        return "green"
    if hue < 200:
        return "cyan"
    if hue < 260:
        return "blue"
    if hue < 290:
        return "violet"
    return "pink"


def _color_label(red: int, green: int, blue: int) -> str:
    hue, saturation, value = colorsys.rgb_to_hsv(
        red / 255,
        green / 255,
        blue / 255,
    )
    if saturation < 0.12:
        if value > 0.85:
            return "white"
        if value < 0.18:
            return "black"
        return "grey"
    return _hue_name(hue * 360)


def _dominant_colors(image: Any, *, limit: int = 8) -> list[dict[str, Any]]:
    if _PILImage is None:
        return []
    thumb = image.convert("RGB").resize((150, 150), _PILImage.Resampling.LANCZOS)
    quantized = thumb.quantize(
        colors=max(limit, 8),
        method=_PILImage.Quantize.MEDIANCUT,
        dither=0,
    )
    palette = quantized.getpalette() or []
    counts: dict[int, int] = {}
    for pixel in quantized.getdata():
        counts[pixel] = counts.get(pixel, 0) + 1
    total = sum(counts.values()) or 1
    result: list[dict[str, Any]] = []
    for index, count in sorted(counts.items(), key=lambda item: -item[1]):
        offset = index * 3
        if offset + 2 >= len(palette):
            continue
        red, green, blue = palette[offset : offset + 3]
        coverage = round(count / total * 100, 1)
        if coverage < 1:
            continue
        result.append(
            {
                "hex": f"#{red:02X}{green:02X}{blue:02X}",
                "name": _color_label(red, green, blue),
                "pct": coverage,
            }
        )
        if len(result) >= limit:
            break
    return result


def _ocr_text(image: Any) -> str:
    if _pytesseract is None or not shutil.which("tesseract"):
        return ""
    try:
        text = _pytesseract.image_to_string(
            image.convert("L"),
            config="--oem 3 --psm 6",
        )
    except Exception as exc:  # pragma: no cover - external OCR failures vary
        logger.debug("local image OCR failed: %s", exc)
        return ""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return " | ".join(lines[:40])[:800]


def analyze_image_for_spec(image_data_url: str) -> dict[str, Any]:
    """Return bounded OCR and palette evidence for one base64 image."""
    if _PILImage is None:
        return {
            "available": False,
            "colors": [],
            "ocr_text": "",
            "description": "",
        }
    try:
        encoded = image_data_url.split(",", 1)[-1]
        raw = base64.b64decode(encoded)
        image = _PILImage.open(io.BytesIO(raw))
    except Exception as exc:
        logger.debug("local image decode failed: %s", exc)
        return {
            "available": False,
            "colors": [],
            "ocr_text": "",
            "description": "",
        }
    colors = _dominant_colors(image)
    ocr_text = _ocr_text(image)
    lines = ["[Reference image — local analysis]"]
    if ocr_text:
        lines.append(f"Visible text (OCR): {ocr_text}")
    if colors:
        palette = ", ".join(
            f"{item['hex']} ({item['name']}, {item['pct']}%)"
            for item in colors
        )
        lines.append(f"Dominant colors: {palette}")
    return {
        "available": True,
        "colors": colors,
        "ocr_text": ocr_text,
        "description": "\n".join(lines),
    }


def image_analysis_prompt_fragment(image_data_url: str) -> str:
    return str(analyze_image_for_spec(image_data_url).get("description") or "")


def ocr_runtime_status() -> dict[str, Any]:
    binary = shutil.which("tesseract")
    if _pytesseract is None:
        return {
            "ready": False,
            "pytesseract": False,
            "tesseract_bin": binary,
            "detail": "Python package pytesseract is not installed",
        }
    if not binary:
        return {
            "ready": False,
            "pytesseract": True,
            "tesseract_bin": None,
            "detail": "tesseract binary not found on PATH",
        }
    return {
        "ready": True,
        "pytesseract": True,
        "tesseract_bin": binary,
        "detail": "ok",
    }


def image_analysis_prompt_fragment_for_chat(image_data_url: str) -> str:
    """Return chat-safe evidence without design-specific instructions."""
    result = analyze_image_for_spec(image_data_url)
    if not result.get("available"):
        return ""
    lines = ["[Attached image — local analysis]"]
    ocr_text = str(result.get("ocr_text") or "").strip()
    if ocr_text:
        lines.append(f"Visible text (OCR): {ocr_text}")
        lines.append("Use the OCR evidence above when the user asks what the image says.")
    else:
        status = ocr_runtime_status()
        detail = status.get("detail") or "no text detected"
        lines.append(f"Visible text (OCR): unavailable — {detail}")
        lines.append("Do not invent text that local analysis did not extract.")
    colors = result.get("colors") or []
    if colors:
        palette = ", ".join(
            f"{item['hex']} ({item.get('name', '?')})" for item in colors[:5]
        )
        lines.append(f"Dominant colors (secondary context): {palette}")
    return "\n".join(lines)
