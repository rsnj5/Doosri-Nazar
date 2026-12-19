"""Parallel dual-extraction using Amazon Textract and Amazon Bedrock Nova (REQ-07)."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import os
import re
import uuid
from typing import Any

import boto3

logger = logging.getLogger(__name__)

DEFAULT_BEDROCK_MODEL_ID = "apac.amazon.nova-lite-v1:0"

NOVA_EXTRACTION_PROMPT = """You are reading an Indian OTC medicine bottle or blister strip label for pediatric safety verification.
Focus FIRST on the printed generic Indian Pharmacopoeia (IP) salt composition panel ("Each ml contains...", "Each 5 ml contains...", "Each tablet contains...").

Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):
{
  "brandName": "string",
  "formulation": "drops | syrup | suspension | tablet | cut_blister | unknown",
  "labelCompleteness": "complete | clipped | unreadable",
  "confidencePct": 0-100 integer,
  "ingredients": [
    {
      "name": "printed active salt name (e.g. Paracetamol IP)",
      "mgPerUnit": number (normalized to mg per 1 mL for drops/syrup/suspension, or mg per 1 tablet for tablet; 0 if missing/unreadable)
    }
  ],
  "expiry": "YYYY-MM" or null (the printed EXPIRY date only, e.g. "EXP. 03/2028" -> "2028-03"; never the MFG/manufacturing date; null if not clearly printed)
}

CRITICAL FAIL-CLOSED RULES:
1. If the image is a scissor-cut blister strip, obscured by foil glare, blurry, or missing the active salt OR mg strength, set "labelCompleteness": "clipped" (or "unreadable") and "confidencePct" < 70.
2. NEVER guess or fill in mg strength from brand memory when foil text is physically clipped or illegible.
3. For "Each 5 ml contains: Paracetamol IP 120 mg", divide by 5 and return mgPerUnit: 24.0.
4. A capsule counts as "tablet" (mgPerUnit is mg per capsule); then end brandName with the word "Capsule".
   Keep release suffixes printed with the name in brandName (e.g. "SR", "ER", "DSR", "MR", "EC").
5. List EVERY active ingredient printed in the composition, including ones such as caffeine.
6. Never guess an expiry date. If only a MFG date is visible, return "expiry": null.
"""


def _strip_data_url_prefix(image_base64: str) -> tuple[bytes, str]:
    raw = image_base64.strip()
    img_format = "jpeg"
    if raw.startswith("data:"):
        header, _, b64_part = raw.partition(",")
        if "png" in header.lower():
            img_format = "png"
        raw = b64_part
    return base64.b64decode(raw), img_format


def _parse_nova_json(text: str) -> dict[str, Any]:
    cleaned = text.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*\})\s*```", cleaned, re.S)
    if fence_match:
        cleaned = fence_match.group(1)
    else:
        brace_match = re.search(r"(\{.*\})", cleaned, re.S)
        if brace_match:
            cleaned = brace_match.group(1)
    parsed = json.loads(cleaned)
    if not isinstance(parsed, dict):
        raise ValueError("Nova output was not a JSON object")
    return parsed


def _run_textract(textract_client: Any, image_bytes: bytes) -> tuple[list[str], int]:
    resp = textract_client.detect_document_text(Document={"Bytes": image_bytes})
    blocks = resp.get("Blocks") or []
    lines = [
        str(b.get("Text", "")).strip()
        for b in blocks
        if b.get("BlockType") == "LINE" and str(b.get("Text", "")).strip()
    ]
    if not lines:
        lines = [
            str(b.get("Text", "")).strip()
            for b in blocks
            if b.get("BlockType") == "WORD" and str(b.get("Text", "")).strip()
        ]
    return lines, len(blocks)


def _run_nova(bedrock_client: Any, model_id: str, image_bytes: bytes, img_format: str) -> dict[str, Any]:
    resp = bedrock_client.converse(
        modelId=model_id,
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "image": {
                            "format": img_format,
                            "source": {"bytes": image_bytes},
                        }
                    },
                    {"text": NOVA_EXTRACTION_PROMPT},
                ],
            }
        ],
        inferenceConfig={"temperature": 0.0, "maxTokens": 800},
    )
    content_blocks = resp.get("output", {}).get("message", {}).get("content", [])
    text_parts = [b.get("text", "") for b in content_blocks if isinstance(b, dict) and "text" in b]
    return _parse_nova_json("\n".join(text_parts))


def _archive_temp_scan(
    s3_client: Any, bucket: str, image_bytes: bytes, img_format: str
) -> None:
    if not bucket:
        return
    key = f"scans/{uuid.uuid4().hex}.{img_format}"
    try:
        s3_client.put_object(
            Bucket=bucket,
            Key=key,
            Body=image_bytes,
            ContentType=f"image/{img_format}",
            ServerSideEncryption="AES256",
        )
    except Exception as exc:
        logger.warning("Non-fatal S3 temp scan archival failure: %s", exc)


def run_parallel_extraction(
    image_base64: str,
    *,
    region_name: str | None = None,
    model_id: str | None = None,
    temp_scan_bucket: str | None = None,
    textract_client: Any = None,
    bedrock_client: Any = None,
    s3_client: Any = None,
) -> dict[str, Any]:
    """Run Textract DetectDocumentText and Bedrock Nova Converse in parallel.

    Fails closed (labelCompleteness='unreadable', confidencePct=0) if decoding or
    either perception call errors.
    """
    region = region_name or os.environ.get("AWS_REGION", "ap-south-1")
    resolved_model_id = model_id or os.environ.get("BEDROCK_MODEL_ID", DEFAULT_BEDROCK_MODEL_ID)
    bucket = (
        temp_scan_bucket
        if temp_scan_bucket is not None
        else (os.environ.get("TEMP_SCAN_BUCKET") or os.environ.get("SCAN_BUCKET_NAME") or "")
    )

    try:
        image_bytes, img_format = _strip_data_url_prefix(image_base64)
        if not image_bytes:
            raise ValueError("Empty image payload")
    except Exception as exc:
        logger.warning("Failed to decode imageBase64: %s", exc)
        return {
            "novaExtraction": {
                "brandName": "Unreadable Image",
                "formulation": "unknown",
                "labelCompleteness": "unreadable",
                "confidencePct": 0,
                "ingredients": [],
            },
            "textractLines": [],
            "textractBlockCount": 0,
            "bedrockModelId": resolved_model_id,
        }

    txt_client = textract_client or boto3.client("textract", region_name=region)
    br_client = bedrock_client or boto3.client("bedrock-runtime", region_name=region)
    storage_client = s3_client or (boto3.client("s3", region_name=region) if bucket else None)

    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_textract = pool.submit(_run_textract, txt_client, image_bytes)
        fut_nova = pool.submit(_run_nova, br_client, resolved_model_id, image_bytes, img_format)
        fut_s3 = (
            pool.submit(_archive_temp_scan, storage_client, bucket, image_bytes, img_format)
            if bucket and storage_client is not None
            else None
        )

        try:
            textract_lines, block_count = fut_textract.result(timeout=15)
        except Exception as exc:
            logger.warning("Textract extraction failed closed: %s", exc)
            textract_lines, block_count = [], 0

        try:
            nova_extraction = fut_nova.result(timeout=20)
        except Exception as exc:
            logger.warning("Bedrock Nova extraction failed closed: %s", exc)
            nova_extraction = {
                "brandName": "Unreadable Label",
                "formulation": "unknown",
                "labelCompleteness": "unreadable",
                "confidencePct": 0,
                "ingredients": [],
            }

        if fut_s3 is not None:
            try:
                fut_s3.result(timeout=5)
            except Exception:
                pass

    return {
        "novaExtraction": nova_extraction,
        "textractLines": textract_lines,
        "textractBlockCount": block_count,
        "bedrockModelId": resolved_model_id,
    }
