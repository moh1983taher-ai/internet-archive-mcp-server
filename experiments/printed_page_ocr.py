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
from pathlib import Path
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



def diagnostic_pass(image, language, psm, digits=False):
    data = io.BytesIO()
    image.save(data, format="PNG")
    command = ["tesseract", "stdin", "stdout", "-l", language, "--psm", str(psm)]
    if digits:
        command += ["-c", "tessedit_char_whitelist=0123456789٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹"]
    run = subprocess.run(
        command + ["tsv"], input=data.getvalue(), capture_output=True,
        timeout=12, check=True, env={**os.environ, "OMP_THREAD_LIMIT": "1"},
    )
    words = []
    for row in csv.DictReader(io.StringIO(run.stdout.decode("utf-8")), delimiter="\t"):
        if row.get("level") == "5" and row.get("text", "").strip():
            words.append({"text": row["text"], "confidence": float(row["conf"]),
                          "box": [int(row[k]) for k in ("left", "top", "width", "height")],
                          "line": [int(row[k]) for k in ("block_num", "par_num", "line_num")]})
    return {"language": language, "psm": psm, "digits_only": digits,
            "size": list(image.size), "words": words}


def diagnose_page(image, leaf, expected):
    image = ImageOps.autocontrast(ImageOps.exif_transpose(image).convert("L"))
    width, height = image.size
    cases = []
    # Repeat original settings exactly, then retain original scale and enlarge
    # a wider strip and central footer/header. Diagnostic only: do not accept
    # numbers from these additional passes as verified page numbers.
    for name, box in [
        ("top12", (0, 0, width, int(height * .12))),
        ("bottom12", (0, int(height * .88), width, height)),
        ("top20", (0, 0, width, int(height * .20))),
        ("bottom20", (0, int(height * .80), width, height)),
        ("top_center", (int(width * .32), 0, int(width * .68), int(height * .20))),
        ("bottom_center", (int(width * .32), int(height * .80), int(width * .68), height)),
    ]:
        crop = image.crop(box)
        if name.endswith("12"):
            if crop.width > 2400:
                crop = crop.resize((2400, round(crop.height * 2400 / crop.width)),
                                   Image.Resampling.LANCZOS)
            settings = [("ara+eng", 11, False), ("eng+ara", 6, False)]
        elif name.endswith("20"):
            settings = [("ara+eng", 11, False)]
        else:
            crop = crop.resize((crop.width * 2, crop.height * 2), Image.Resampling.LANCZOS)
            settings = [("ara", 11, False), ("ara+eng", 11, True)]
        for lang, psm, digits in settings:
            try:
                result = diagnostic_pass(crop, lang, psm, digits)
                groups = defaultdict(list)
                for word in result["words"]:
                    groups[tuple(word["line"])].append(word)
                result["numeric_tokens"] = [
                    w for w in result["words"] if normalize_number(w["text"]) is not None
                ]
                result["isolated_numeric_lines"] = [
                    {"text": " ".join(w["text"] for w in group),
                     "confidence": min(w["confidence"] for w in group)}
                    for group in groups.values()
                    if normalize_number(" ".join(w["text"] for w in group)) is not None
                ]
                # Keep full raw OCR in a report but concise diagnostic lines on stdout.
                result["expected_token_found"] = any(
                    normalize_number(w["text"]) == expected for w in result["words"]
                )
                print(json.dumps({"leaf": leaf, "expected": expected, "crop": name,
                                  "size": result["size"], "language": lang, "psm": psm,
                                  "digits_only": digits, "tokens": result["numeric_tokens"],
                                  "isolated_lines": result["isolated_numeric_lines"],
                                  "expected_token_found": result["expected_token_found"],
                                  "raw_preview": " ".join(w["text"] for w in result["words"])[:240]},
                                 ensure_ascii=False), flush=True)
                cases.append({"crop": name, "original_box": box, **result})
            except Exception as error:
                cases.append({"crop": name, "error": str(error)})
    return {"leaf": leaf, "expected": expected, "image_size": [width, height], "passes": cases}

def run_diagnostics():
    results = []
    for leaf, expected in [(311, "312"), (312, "313"), (490, "491")]:
        try:
            image = archive_image("1_20240526_20240526_1353", "شرح مختصر القدوري ج 2", leaf)
            print(json.dumps({"leaf": leaf, "source_size": list(image.size)}, ensure_ascii=False), flush=True)
            results.append(diagnose_page(image, leaf, expected))
        except Exception as error:
            results.append({"leaf": leaf, "error": str(error)})
    with open("page-ocr-diagnostics.json", "w", encoding="utf-8") as report:
        json.dump(results, report, ensure_ascii=False, indent=2)
    return 0 if all("passes" in result for result in results) else 1



def native_archive_image(identifier, document, leaf):
    """Fetch the original JP2 member, then decode locally without downsampling."""
    if leaf < 0:
        raise ValueError("Negative scan leaf")
    for value in (identifier, document):
        if not value or value in (".", "..") or any(c in value for c in "/\\?#\r\n"):
            raise ValueError("Invalid Archive path component")
    quote = lambda s: urllib.parse.quote(s, safe="")
    member = f"{document}_jp2/{document}_{leaf:04d}.jp2"
    url = (f"https://archive.org/download/{quote(identifier)}/"
           f"{quote(document + '_jp2.zip')}/{quote(member)}")
    request = urllib.request.Request(url, headers={"User-Agent": "ResearchTools page OCR experiment"})
    with urllib.request.urlopen(request, timeout=25) as response:
        payload = response.read(MAX_IMAGE_BYTES + 1)
    if len(payload) > MAX_IMAGE_BYTES:
        raise ValueError("Native scan exceeds size limit")
    with Image.open(io.BytesIO(payload)) as image:
        if image.format != "JPEG2000":
            raise ValueError(f"Expected original JPEG2000; got {image.format}")
        size = image.size
        image.load()
        return image.convert("L"), {"format": "JPEG2000", "bytes": len(payload), "native_size": list(size)}


def run_native_diagnostics():
    output = Path("native-page-diagnostics")
    output.mkdir(exist_ok=True)
    results = []
    identifier = "1_20240526_20240526_1353"
    document = "شرح مختصر القدوري ج 2"
    for leaf, expected in [(311, "312"), (312, "313"), (490, "491")]:
        result = {"leaf": leaf, "expected": expected, "passes": []}
        try:
            image, metadata = native_archive_image(identifier, document, leaf)
            result.update(metadata)
            print(json.dumps({"leaf": leaf, **metadata}, ensure_ascii=False), flush=True)
            image = ImageOps.autocontrast(image)
            width, height = image.size
            image.save(output / f"{leaf}-page.jpg", quality=94)
            # Preserve native resolution; inspect narrow outer edges and wider strips.
            for edge in ("top", "bottom"):
                for fraction in (.06, .12, .20):
                    y0, y1 = (0, int(height * fraction)) if edge == "top" else (int(height * (1-fraction)), height)
                    crop = image.crop((0, y0, width, y1))
                    name = f"{edge}-{int(fraction*100)}"
                    crop.save(output / f"{leaf}-{name}.png")
                    for language, psm in [("ara", 11), ("ara+eng", 6)]:
                        try:
                            read = diagnostic_pass(crop, language, psm)
                            tokens = [w for w in read["words"] if normalize_number(w["text"]) is not None]
                            match = any(normalize_number(w["text"]) == expected for w in tokens)
                            entry = {"leaf": leaf, "crop": name, "language": language,
                                     "psm": psm, "expected_token_found": match, "tokens": tokens}
                            result["passes"].append({**entry, "words": read["words"]})
                            print(json.dumps(entry, ensure_ascii=False), flush=True)
                        except Exception as error:
                            result["passes"].append({"crop": name, "language": language, "error": str(error)})
        except Exception as error:
            result["error"] = str(error)
            print(json.dumps(result, ensure_ascii=False), flush=True)
        results.append(result)
    summary = {"pages": len(results),
               "native_images_loaded": sum("native_size" in r for r in results),
               "pages_with_expected_raw_token": sum(any(p.get("expected_token_found") for p in r["passes"]) for r in results),
               "results": results}
    (output / "report.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k:v for k,v in summary.items() if k != "results"}, ensure_ascii=False), flush=True)
    # This is diagnosis, not a production accuracy test.
    return 0 if summary["native_images_loaded"] == len(results) else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--image", help="Local page image")
    source.add_argument("--archive", nargs=3, metavar=("IDENTIFIER", "DOCUMENT", "LEAF"))
    source.add_argument("--benchmark", action="store_true", help="Test three previously checked pages")
    source.add_argument("--diagnose", action="store_true", help="Inspect raw OCR and crop variants")
    source.add_argument("--diagnose-native", action="store_true", help="Compare native JP2 margins")
    args = parser.parse_args()
    if args.diagnose_native:
        return run_native_diagnostics()
    if args.diagnose:
        return run_diagnostics()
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
