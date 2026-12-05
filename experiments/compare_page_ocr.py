#!/usr/bin/env python3
"""Compare OCR engines on native scans; experimental, not production."""
import argparse
import json
import os
import resource
import time
from pathlib import Path

os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

import numpy as np
from PIL import ImageOps
from printed_page_ocr import native_archive_image, normalize_number


def peak_mib():
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)


def make_reader(engine):
    if engine == "paddle":
        from paddleocr import PaddleOCR
        reader = PaddleOCR(
            device="cpu",
            text_detection_model_name="PP-OCRv5_mobile_det",
            text_recognition_model_name="arabic_PP-OCRv5_mobile_rec",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            enable_mkldnn=False,
            cpu_threads=2,
            text_det_limit_side_len=3072,
            text_det_limit_type="max",
        )

        def read(image):
            result = []
            for page in reader.predict(np.asarray(image.convert("RGB"))):
                for value, score in zip(page["rec_texts"], page["rec_scores"]):
                    result.append({"text": str(value), "confidence": float(score)})
            return result
        return read

    import easyocr
    import torch
    torch.set_num_threads(2)
    reader = easyocr.Reader(["ar", "en"], gpu=False, verbose=False)

    def read(image):
        return [
            {"text": str(value), "confidence": float(score)}
            for _, value, score in reader.readtext(
                np.asarray(image.convert("RGB")), detail=1, paragraph=False,
                canvas_size=3072, mag_ratio=1.0, workers=0,
            )
        ]
    return read


def numeric_tokens(rows):
    # Only standalone numeric recognition results, not digits picked out
    # of bibliographic citations or prose. Retain all candidates for diagnosis.
    result = []
    for row in rows:
        number = normalize_number(row["text"])
        if number is not None:
            result.append({**row, "number": number})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=["paddle", "easyocr"], required=True)
    args = parser.parse_args()
    engine = args.engine
    output = Path(f"comparison-{engine}.json")
    report = {"engine": engine, "pages": [], "status": "incomplete"}
    start = time.monotonic()
    try:
        reader = make_reader(engine)
        report["initialization_seconds"] = round(time.monotonic() - start, 2)
        report["initialization_peak_mib"] = peak_mib()
        print(json.dumps({"engine": engine, "initialized": True,
                          "seconds": report["initialization_seconds"],
                          "peak_mib": peak_mib()}), flush=True)
        for leaf, expected in [(311, "312"), (312, "313"), (490, "491")]:
            page = {"leaf": leaf, "expected": expected, "passes": []}
            report["pages"].append(page)
            try:
                download_start = time.monotonic()
                image, meta = native_archive_image(
                    "1_20240526_20240526_1353", "شرح مختصر القدوري ج 2", leaf
                )
                page.update(meta)
                page["download_seconds"] = round(time.monotonic() - download_start, 2)
                image = ImageOps.autocontrast(image)
                w, h = image.size
                # Same regions for both engines. No use of expected value
                # or scan leaf in OCR or candidate selection.
                for region, box in [
                    ("top12", (0, 0, w, int(h * .12))),
                    ("bottom12", (0, int(h * .88), w, h)),
                    ("top20", (0, 0, w, int(h * .20))),
                    ("bottom20", (0, int(h * .80), w, h)),
                ]:
                    t = time.monotonic()
                    try:
                        rows = reader(image.crop(box))
                        tokens = numeric_tokens(rows)
                        entry = {
                            "region": region, "seconds": round(time.monotonic() - t, 2),
                            "numeric_tokens": tokens,
                            "expected_raw_token_found": any(
                                row["number"] == expected for row in tokens
                            ),
                            "peak_mib": peak_mib(),
                        }
                        page["passes"].append({**entry, "raw": rows})
                        print(json.dumps({"engine": engine, "leaf": leaf, **entry},
                                         ensure_ascii=False), flush=True)
                    except Exception as error:
                        page["passes"].append({"region": region, "error": str(error)})
                        print(json.dumps({"engine": engine, "leaf": leaf,
                                          "region": region, "error": str(error)},
                                         ensure_ascii=False), flush=True)
                # Conservative, identical decision rule for both engines.
                # Require the sole isolated candidate to recur in two crops.
                counts = {}
                for p in page["passes"]:
                    for number in {r["number"] for r in p.get("numeric_tokens", [])
                                   if r["confidence"] >= .75}:
                        counts[number] = counts.get(number, 0) + 1
                repeated = [number for number, count in counts.items() if count >= 2]
                candidate = repeated[0] if len(repeated) == 1 else None
                page["candidate"] = candidate
                page["correct"] = candidate == expected
                page["raw_hit"] = any(p.get("expected_raw_token_found", False)
                                      for p in page["passes"])
                page["peak_mib"] = peak_mib()
                print(json.dumps({"engine": engine, "leaf": leaf, "expected": expected,
                                  "candidate": candidate, "correct": page["correct"],
                                  "raw_hit": page["raw_hit"], "peak_mib": peak_mib()},
                                 ensure_ascii=False), flush=True)
            except Exception as error:
                page["error"] = str(error)
        report["status"] = "completed"
    except Exception as error:
        report["status"] = "initialization_failed"
        report["error"] = repr(error)
    pages = report["pages"]
    report["summary"] = {
        "sample_size": 3,
        "pages_tested": len(pages),
        "correct": sum(p.get("correct", False) for p in pages),
        "wrong": sum(p.get("candidate") is not None and not p.get("correct") for p in pages),
        "raw_hits": sum(p.get("raw_hit", False) for p in pages),
        "unresolved": 3 - sum(p.get("candidate") is not None for p in pages),
        "peak_mib": peak_mib(),
        "total_seconds": round(time.monotonic() - start, 2),
    }
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "pages"},
                     ensure_ascii=False), flush=True)
    # Diagnostic run is successful only when every page has been processed.
    # OCR accuracy is a separate measurement, never inferred from CI status.
    return 0 if report["status"] == "completed" and len(pages) == 3 and all(
        len(p["passes"]) == 4 and all("error" not in q for q in p["passes"])
        for p in pages
    ) else 1


if __name__ == "__main__":
    raise SystemExit(main())
