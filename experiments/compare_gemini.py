#!/usr/bin/env python3
"""Blind comparison of Gemini vision on the same three full-resolution scans."""
import base64
import statistics
import io
import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from PIL import Image
from printed_page_ocr import native_archive_image, normalize_number

MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.6-flash").strip()
PROMPT = """Inspect this complete scanned Arabic book page visually. Find the printed page number (pagination), wherever it is printed. Ignore footnote markers, reference numbers, decorative ornaments and handwritten marks. Read the actual digits as printed; do not infer missing digits or guess a number. Return JSON only with fields printed_digits (string or null), location (short description of exact physical location), and note (brief visual evidence or reason unreadable). If uncertain, return null. Do not transcribe the body text."""


def recognize(image, key, variant):
    # No leaf number, identifier, expected number or filename in the API request.
    buf = io.BytesIO()
    image.convert("RGB").save(buf, format="JPEG", quality=96, subsampling=0)
    prompt = PROMPT if variant == "full_minimal" else (
        "The image contains the top and bottom strips of one scanned Arabic book page, separated by a white gap. "
        "The strips preserve their original positions within each margin. " +
        PROMPT.replace("complete scanned Arabic book page", "pair of page margins")
    )
    payload = {
        "contents": [{"parts": [
            {"inlineData": {"mimeType": "image/jpeg",
                            "data": base64.b64encode(buf.getvalue()).decode("ascii")}},
            {"text": prompt}
        ]}],
        "generationConfig": {"responseMimeType": "application/json", "maxOutputTokens": 1024,
                             "thinkingConfig": {"thinkingLevel": "MINIMAL"}},
    }
    req = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
        data=json.dumps(payload).encode("utf-8"),
        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as response:
            data = json.load(response)
    except urllib.error.HTTPError as error:
        # Never log headers, request contents, or the API key.
        detail = json.loads(error.read(65536)).get("error", {})
        raise RuntimeError(f"Gemini HTTP {error.code}: {detail.get('status', 'UNKNOWN')}") from None
    candidate = data.get("candidates", [{}])[0]
    parts = candidate.get("content", {}).get("parts", [])
    raw = "".join(p.get("text", "") for p in parts if not p.get("thought"))
    result = json.loads(raw)
    if not isinstance(result, dict):
        raise ValueError("Expected a JSON object")
    digits = result.get("printed_digits")
    return {
        "printed_digits": digits,
        "number": normalize_number(digits) if isinstance(digits, str) else None,
        "location": result.get("location"),
        "note": result.get("note"),
        "model_version": data.get("modelVersion"),
        "usage": data.get("usageMetadata"),
        "finish_reason": candidate.get("finishReason"),
        "image_size": list(image.size),
        "jpeg_bytes": len(buf.getvalue()),
    }


def margin_image(image):
    """Preserve native pixels in both margins; exclude most body text."""
    w, h = image.size
    strip = max(1, round(h * 0.16))
    gap = 48
    result = Image.new("L", (w, 2 * strip + gap), 255)
    result.paste(image.crop((0, 0, w, strip)), (0, 0))
    result.paste(image.crop((0, h - strip, w, h)), (0, strip + gap))
    return result


def summarize(rows, variant):
    completed = [r for r in rows if "number" in r]
    times = [r["api_seconds"] for r in completed]
    tokens = [r["usage"]["totalTokenCount"] for r in completed
              if r.get("usage") and "totalTokenCount" in r["usage"]]
    return {
        "variant": variant,
        "requests_completed": len(completed),
        "correct": sum(r.get("correct", False) for r in completed),
        "wrong": sum(r.get("number") is not None and not r.get("correct", False) for r in completed),
        "unresolved": 3 - sum(r.get("number") is not None for r in completed),
        "mean_api_seconds": round(statistics.mean(times), 2) if times else None,
        "mean_total_tokens": round(statistics.mean(tokens), 1) if tokens else None,
    }


def main():
    report = {"model": MODEL, "status": "incomplete", "pages": []}
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        report["status"] = "missing_api_key"
        print("Gemini benchmark cannot run: repository secret GEMINI_API_KEY is missing.")
    elif not re.fullmatch(r"gemini-[A-Za-z0-9._-]+", MODEL):
        report["status"] = "invalid_model"
    else:
        for i, (leaf, expected) in enumerate([(311, "312"), (312, "313"), (490, "491")]):
            item = {"leaf": leaf, "expected": expected, "variants": []}
            report["pages"].append(item)
            try:
                start = time.monotonic()
                image, meta = native_archive_image(
                    "1_20240526_20240526_1353", "شرح مختصر القدوري ج 2", leaf)
                item.update(meta)
                item["download_seconds"] = round(time.monotonic() - start, 2)
                # Alternate execution order to reduce systematic warm-up bias.
                variants = [("margins_minimal", margin_image(image)), ("full_minimal", image)]
                if i % 2:
                    variants.reverse()
                for variant, sample in variants:
                    row = {"variant": variant, "leaf": leaf, "expected": expected}
                    try:
                        start = time.monotonic()
                        row.update(recognize(sample, key, variant))
                        row["api_seconds"] = round(time.monotonic() - start, 2)
                        row["correct"] = row["number"] == expected
                    except Exception as error:
                        row["error"] = str(error).replace(key, "[REDACTED]")
                    item["variants"].append(row)
                    print(json.dumps(row, ensure_ascii=False), flush=True)
            except Exception as error:
                item["error"] = str(error).replace(key, "[REDACTED]")
                print(json.dumps(item, ensure_ascii=False), flush=True)
        report["status"] = "completed" if len(report["pages"]) == 3 and all(
            len(p["variants"]) == 2 and all("error" not in v for v in p["variants"])
            for p in report["pages"]) else "request_failed"
    report["summary"] = [
        summarize([v for p in report["pages"] for v in p["variants"] if v["variant"] == name], name)
        for name in ("full_minimal", "margins_minimal")
    ]
    Path("comparison-gemini.json").write_text(json.dumps(report, ensure_ascii=False, indent=2),
                                              encoding="utf-8")
    print(json.dumps({"status": report["status"], "summary": report["summary"]},
                     ensure_ascii=False), flush=True)
    return 0 if report["status"] == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
