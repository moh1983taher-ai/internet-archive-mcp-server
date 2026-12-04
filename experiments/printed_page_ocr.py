#!/usr/bin/env python3
"""Experimental printed-page OCR. Not connected to the production MCP server."""
import argparse
import csv
import io
import json
import os
import re
import subprocess
import time
import unicodedata
import urllib.parse
import urllib.request
from collections import defaultdict
from PIL import Image, ImageOps

MAX_IMAGE_BYTES = 16 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 30_000_000


def archive_image(identifier, document, leaf):
    """Fetch only one scan leaf; preserve the volume's JP2 member path."""
    if leaf < 0:
        raise ValueError("Negative scan leaf")
    for value in (identifier, document):
        if not value or value in (".", "..") or any(c in value for c in "/\\?#\r\n"):
            raise ValueError("Invalid Archive path component")
    quote = lambda s: urllib.parse.quote(s, safe="")
    member = f"{document}_jp2/{document}_{leaf:04d}.jp2"
    url = (f"https://archive.org/download/{quote(identifier)}/"
           f"{quote(document + '_jp2.zip')}/{quote(member)}?ext=jpg")
    request = urllib.request.Request(url, headers={"User-Agent": "ResearchTools page OCR experiment"})
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = response.read(MAX_IMAGE_BYTES + 1)
    if len(payload) > MAX_IMAGE_BYTES:
        raise ValueError("Page image exceeds size limit")
    if not payload.startswith(b"\xff\xd8\xff"):
        raise ValueError("Archive did not return a JPEG")
    with Image.open(io.BytesIO(payload)) as image:
        return image.convert("L")


def normalize_number(value):
    """Accept standalone decimal numbers, including Arabic-Indic digits."""
    value = value.strip().strip("()[]{}«»ـ-–—")
    if not re.fullmatch(r"\d{1,5}", value):
        return None
    return str(int("".join(str(unicodedata.decimal(c)) for c in value)))


def scan_margin(image, language, psm):
    # Read full OCR lines instead of whitelisting digits: a whitelist can
    # turn Arabic body text into spurious numbers.
    data = io.BytesIO()
    image.save(data, format="PNG")
    run = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", language, "--psm", str(psm), "tsv"],
        input=data.getvalue(), capture_output=True, timeout=8, check=True,
        env={**os.environ, "OMP_THREAD_LIMIT": "1"},
    )
    lines = defaultdict(list)
    for row in csv.DictReader(io.StringIO(run.stdout.decode("utf-8")), delimiter="\t"):
        if row.get("level") != "5" or not row.get("text", "").strip():
            continue
        key = tuple(row[k] for k in ("block_num", "par_num", "line_num"))
        lines[key].append((row["text"], float(row["conf"])))
    found = {}
    for words in lines.values():
        number = normalize_number(" ".join(w[0] for w in words))
        confidence = min(w[1] for w in words)
        if number is not None and confidence >= 65:
            found[number] = max(found.get(number, 0), confidence)
    return found


def read_printed_number(image):
    """Two OCR passes must agree on one isolated numeric line in one margin.

    This is an experimental heuristic, not a validated confidence score.
    No scan-leaf arithmetic or metadata number is used to select a result.
    """
    image = ImageOps.autocontrast(ImageOps.exif_transpose(image).convert("L"))
    width, height = image.size
    if width < 300 or height < 300:
        raise ValueError("Page image is too small")
    margins = {
        "top": image.crop((0, 0, width, max(1, int(height * 0.12)))),
        "bottom": image.crop((0, int(height * 0.88), width, height)),
    }
    evidence = []
    accepted = set()
    for location, margin in margins.items():
        # Bound width, preserving the aspect ratio and original orientation.
        if margin.width > 2400:
            margin = margin.resize((2400, round(margin.height * 2400 / margin.width)),
                                   Image.Resampling.LANCZOS)
        first = scan_margin(margin, "ara+eng", 11)
        second = scan_margin(margin, "eng+ara", 6)
        agreed = sorted(set(first) & set(second))
        evidence.append({"margin": location, "pass_1": first, "pass_2": second,
                         "agreement": agreed})
        accepted.update(agreed)
    number = next(iter(accepted)) if len(accepted) == 1 else None
    return {"printed_page_number_candidate": number,
            "status": "ocr_agreement" if number is not None else "unresolved",
            "evidence": evidence}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--image", help="Local page image")
    source.add_argument("--archive", nargs=3, metavar=("IDENTIFIER", "DOCUMENT", "LEAF"))
    source.add_argument("--benchmark", action="store_true", help="Test three previously checked pages")
    args = parser.parse_args()
    if args.benchmark:
        identifier = "1_20240526_20240526_1353"
        document = "شرح مختصر القدوري ج 2"
        cases = [(311, "312"), (312, "313"), (490, "491")]
        results = []
        for leaf, expected in cases:
            start = time.monotonic()
            try:
                result = read_printed_number(archive_image(identifier, document, leaf))
            except Exception as error:
                result = {"status": "error", "error": str(error)}
            results.append({"leaf": leaf, "expected": expected,
                            "correct": result.get("printed_page_number_candidate") == expected,
                            "elapsed_seconds": round(time.monotonic() - start, 2), **result})
        report = {"sample_size": len(results),
                  "correct": sum(r["correct"] for r in results),
                  "wrong": sum(r.get("printed_page_number_candidate") is not None
                               and not r["correct"] for r in results),
                  "unresolved_or_error": sum(r.get("printed_page_number_candidate") is None
                                             for r in results),
                  "results": results}
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if all(r["correct"] for r in results) else 1
    if args.image:
        with Image.open(args.image) as image:
            result = read_printed_number(image)
    else:
        identifier, document, leaf = args.archive
        result = read_printed_number(archive_image(identifier, document, int(leaf)))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["printed_page_number_candidate"] is not None else 1


if __name__ == "__main__":
    raise SystemExit(main())
