"""Calm bilingual Hindi/English explanation and Amazon Polly synthesis (REQ-11, ADR-0003)."""

from __future__ import annotations

import base64
import logging
import os
from typing import Any

import boto3

logger = logging.getLogger(__name__)


def build_explanation_text(
    *,
    verdict: str,
    reason_codes: list[str],
    language: str,
    pk_summary: dict[str, Any],
    extraction: dict[str, Any],
) -> str:
    """Generate deterministic calm Hindi (hi) or English (en) safety explanation."""
    lang = "hi" if language == "hi" else "en"
    brand = str(extraction.get("brandName") or "this medicine")
    pcm_single = pk_summary.get("pcmSingleMgPerKg", 0.0)
    pcm_24h = pk_summary.get("pcm24hProjectedMgPerKg", 0.0)
    pcm_cap = pk_summary.get("pcmSingleCapMgPerKg", 15.0)
    pcm_24h_cap = pk_summary.get("pcm24hCapMgPerKg", 60.0)
    age_months = pk_summary.get("childAgeMonths", 0)
    weight_kg = pk_summary.get("childWeightKg", 0.0)
    unchecked = ", ".join(str(n).replace("_", " ") for n in pk_summary.get("uncheckedIngredients") or [])
    # When the medicine is ibuprofen, speak ibuprofen numbers and limits instead of paracetamol's.
    if float(pk_summary.get("ibuSingleMgPerKg", 0.0) or 0.0) > 0 and float(pcm_single or 0.0) <= 0:
        pcm_single = pk_summary.get("ibuSingleMgPerKg", 0.0)
        pcm_24h = pk_summary.get("ibu24hProjectedMgPerKg", 0.0)
        pcm_cap = pk_summary.get("ibuSingleCapMgPerKg", 10.0)
        pcm_24h_cap = pk_summary.get("ibu24hCapMgPerKg", 30.0)

    # Cetirizine/levocetirizine are dosed in mg by age band, not mg/kg (REQ-17).
    ah_name, ah = next(
        ((n, v) for n, v in (pk_summary.get("antihistamines") or {}).items() if float(v.get("singleMg") or 0) > 0),
        ("", {}),
    )
    ah_only = bool(ah) and float(pk_summary.get("pcmSingleMgPerKg", 0.0) or 0.0) <= 0 and float(
        pk_summary.get("ibuSingleMgPerKg", 0.0) or 0.0
    ) <= 0

    if lang == "hi":
        disclaimer = "यह केवल सुरक्षा जांच है, चिकित्सा सलाह नहीं। कृपया डॉक्टर या फार्मासिस्ट से पुष्टि करें।"
        if verdict == "ALLOW" and ah_only:
            return (
                f"सुरक्षा जांच अनुमति (ALLOW): {brand} में {ah['singleMg']:g} mg {ah_name} है, जो इस उम्र के लिए लेबल की सीमा "
                f"({ah['singleMaxMg']:g} mg प्रति खुराक, 24 घंटे में {ah['max24hMg']:g} mg) के भीतर है। "
                f"देने से पहले मापने वाले कप की जांच करें। {disclaimer}"
            )
        if verdict == "ALLOW":
            return (
                f"सुरक्षा जांच अनुमति (ALLOW): {brand} की प्रस्तावित मात्रा {weight_kg:g} kg बच्चे के लिए "
                f"एकल खुराक {pcm_single:g} mg/kg (सीमा {pcm_cap:g} mg/kg) और 24 घंटे का कुल योग "
                f"{pcm_24h:g} mg/kg (सीमा {pcm_24h_cap:g} mg/kg) के भीतर है। "
                f"देने से पहले ड्रॉपर या मापने वाले कप की जांच करें। {disclaimer}"
            )

        reasons_hi: list[str] = []
        if "KILL_SWITCH_ACTIVE" in reason_codes:
            reasons_hi.append("सिस्टम सुरक्षा लॉक सक्रिय है, इसलिए यह खुराक रोकी गई है।")
        if "UNVERIFIABLE_LABEL" in reason_codes:
            reasons_hi.append(
                f"{brand} का लेबल या कटी हुई पट्टी से नमक और mg की मात्रा स्पष्ट रूप से सत्यापित नहीं हो सकी (अनुमान नहीं लगाया जाएगा)।"
            )
        if "ANTIHISTAMINE_UNDER_2Y" in reason_codes:
            reasons_hi.append("सेटिरिज़िन और लेवोसेटिरिज़िन के लेबल कहते हैं कि 2 साल से कम उम्र के बच्चे को देने से पहले डॉक्टर से पूछें।")
        if "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED" in reason_codes and ah:
            reasons_hi.append(
                f"{ah['singleMg']:g} mg {ah_name} इस उम्र के लिए लेबल की सीमा ({ah['singleMaxMg']:g} mg प्रति खुराक) से अधिक है।"
            )
        if "ANTIHISTAMINE_24H_LIMIT" in reason_codes and ah:
            reasons_hi.append(
                f"इस खुराक से 24 घंटे में {ah_name} {ah['projected24hMg']:g} mg हो जाएगा; इस उम्र के लिए लेबल {ah['max24hMg']:g} mg तक की अनुमति देता है।"
            )
        if "ANTIHISTAMINE_MIN_INTERVAL" in reason_codes and ah:
            reasons_hi.append(f"बहुत जल्दी: इस उम्र में {ah_name} की दो खुराकों के बीच लेबल का अंतर {ah['minGapHours']} घंटे है।")
        if "NO_DOSE_RULE" in reason_codes:
            reasons_hi.append(
                f"जांच नहीं हुई — फार्मासिस्ट से पूछें: इस ऐप में {unchecked} के लिए खुराक नियम नहीं है, इसलिए कोई मात्रा सुरक्षित नहीं बताई जा सकती।"
            )
        if "UNDER_4_RESTRICTED_FDC" in reason_codes:
            reasons_hi.append(
                f"MoHFW S.O. 4595(E) के अनुसार 4 वर्ष से कम ({age_months} माह) के बच्चों में क्लोरफेनिरामिन और फिनाइलफ्रिन मिश्रण प्रतिबंधित है।"
            )
        if "UNDER_6M_IBUPROFEN" in reason_codes:
            reasons_hi.append("6 माह से कम उम्र के शिशुओं में इबुप्रोफेन प्रतिबंधित है।")
        if "UNDER_3M_DOCTOR_REQUIRED" in reason_codes:
            reasons_hi.append(
                "3 माह से कम उम्र के शिशु को कोई भी दवा देने से पहले डॉक्टर से बात करें। इस उम्र में बुखार गंभीर हो सकता है।"
            )
        if "SINGLE_DOSE_EXCEEDED" in reason_codes:
            reasons_hi.append(
                f"एकल खुराक {pcm_single:g} mg/kg है जो सुरक्षित सीमा {pcm_cap:g} mg/kg से अधिक है (ड्रॉप्स और सिरप की सांद्रता में अंतर जांचें)।"
            )
        if "CUMULATIVE_24H_LIMIT" in reason_codes:
            reasons_hi.append(
                f"24 घंटे का कुल पैरासिटामोल स्तर {pcm_24h:g} mg/kg तक पहुंच रहा है जो {pcm_24h_cap:g} mg/kg की दैनिक सीमा से अधिक है।"
            )
        if "MIN_INTERVAL_VIOLATED" in reason_codes:
            reasons_hi.append("पिछली खुराक के बाद न्यूनतम अंतर (पैरासिटामोल 4 घंटे, इबुप्रोफेन 6 घंटे) पूरा नहीं हुआ है।")
        if "PCM_IBU_SWITCH_NEEDS_ADVICE" in reason_codes:
            reasons_hi.append(
                "NHS सलाह देता है कि पैरासिटामोल और इबुप्रोफेन एक साथ न दें। इन्हें बदल-बदल कर तभी दें जब डॉक्टर या नर्स ने कहा हो।"
            )
        if "UNSAFE_TABLET_SPLIT" in reason_codes:
            reasons_hi.append("बच्चों के लिए वयस्क या नॉन-स्प्लिटेबल गोली को आधा तोड़ना असुरक्षित है।")
        if "DUPLICATE_CAREGIVER_WINDOW" in reason_codes:
            reasons_hi.append("दूसरे अभिभावक द्वारा अभी हाल ही में एक खुराक दर्ज की गई है।")

        body = " ".join(reasons_hi) if reasons_hi else "सुरक्षा मानकों के कारण यह खुराक रोकी गई है।"
        return f"रुकें — सुरक्षा रोक (DENY): {body} कृपया यह दवा न दें। {disclaimer}"

    # English (en-IN)
    disclaimer = "Safety double-check only — NOT medical advice. Always confirm with a doctor or pharmacist."
    if verdict == "ALLOW" and ah_only:
        return (
            f"Safety check ALLOW for {brand}: {ah['singleMg']:g} mg {ah_name} is within the label limit for this age "
            f"({ah['singleMaxMg']:g} mg per dose, {ah['max24hMg']:g} mg in 24 hours). "
            f"Check the measuring cup before giving it. {disclaimer}"
        )
    if verdict == "ALLOW":
        return (
            f"Safety check ALLOW for {brand} ({weight_kg:g} kg child): single dose is {pcm_single:g} mg/kg "
            f"(limit {pcm_cap:g} mg/kg) and projected 24h total is {pcm_24h:g} mg/kg "
            f"(limit {pcm_24h_cap:g} mg/kg). Double-check your measuring syringe before giving. {disclaimer}"
        )

    reasons_en: list[str] = []
    if "KILL_SWITCH_ACTIVE" in reason_codes:
        reasons_en.append("Emergency safety kill switch is active; all evaluations fail closed.")
    if "UNVERIFIABLE_LABEL" in reason_codes:
        reasons_en.append(
            f"Label integrity check failed for {brand}: active salt and numeric strength could not be verified on the label/cut strip."
        )
    if "ANTIHISTAMINE_UNDER_2Y" in reason_codes:
        reasons_en.append("Cetirizine and levocetirizine labels say to ask a doctor before giving them to a child under 2 years.")
    if "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED" in reason_codes and ah:
        reasons_en.append(
            f"{ah['singleMg']:g} mg {ah_name} is more than the label allows for this age ({ah['singleMaxMg']:g} mg per dose)."
        )
    if "ANTIHISTAMINE_24H_LIMIT" in reason_codes and ah:
        reasons_en.append(
            f"This dose would take {ah_name} to {ah['projected24hMg']:g} mg in 24 hours; the label allows {ah['max24hMg']:g} mg at this age."
        )
    if "ANTIHISTAMINE_MIN_INTERVAL" in reason_codes and ah:
        reasons_en.append(f"Too soon: the label gap between {ah_name} doses at this age is {ah['minGapHours']} hours.")
    if "NO_DOSE_RULE" in reason_codes:
        reasons_en.append(
            f"Not checked — ask a pharmacist: MatraGate has no dose rule for {unchecked}, so it cannot say any amount is safe."
        )
    if "UNDER_4_RESTRICTED_FDC" in reason_codes:
        reasons_en.append(
            f"Blocked under MoHFW S.O. 4595(E): chlorpheniramine + phenylephrine FDC is restricted in children under 4 years (child is {age_months} months)."
        )
    if "UNDER_6M_IBUPROFEN" in reason_codes:
        reasons_en.append("Ibuprofen is restricted in infants under 6 months of age.")
    if "UNDER_3M_DOCTOR_REQUIRED" in reason_codes:
        reasons_en.append(
            "Babies under 3 months need a doctor before any medicine: fever at this age can be a sign of serious illness."
        )
    if "SINGLE_DOSE_EXCEEDED" in reason_codes:
        reasons_en.append(
            f"Proposed single dose delivers {pcm_single:g} mg/kg paracetamol, exceeding the {pcm_cap:g} mg/kg single-dose cap (check drops vs syrup strength)."
        )
    if "CUMULATIVE_24H_LIMIT" in reason_codes:
        reasons_en.append(
            f"Projected 24h paracetamol total is {pcm_24h:g} mg/kg, exceeding the {pcm_24h_cap:g} mg/kg/day ceiling."
        )
    if "MIN_INTERVAL_VIOLATED" in reason_codes:
        reasons_en.append(
            "The minimum gap since the last dose has not passed (paracetamol 4 hours, ibuprofen 6 hours)."
        )
    if "PCM_IBU_SWITCH_NEEDS_ADVICE" in reason_codes:
        reasons_en.append(
            "The NHS advises not giving paracetamol and ibuprofen together. Only switch between them if a doctor or nurse told you to."
        )
    if "UNSAFE_TABLET_SPLIT" in reason_codes:
        reasons_en.append("Splitting an adult or non-splittable tablet for a young child is unsafe.")
    if "DUPLICATE_CAREGIVER_WINDOW" in reason_codes:
        reasons_en.append("Another caregiver recorded a dose within the concurrency protection window.")

    body = " ".join(reasons_en) if reasons_en else "Dose blocked by formal Cedar safety policy."
    return f"STOP — Safety DENY: {body} Do not administer. {disclaimer}"


def synthesize_voice_explanation(
    text: str,
    *,
    language: str,
    region_name: str | None = None,
    polly_client: Any = None,
) -> str | None:
    """Synthesize calm MP3 audio via Amazon Polly when USE_AWS_POLLY=true, else None."""
    default_polly = "true" if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else "false"
    use_polly = os.environ.get("USE_AWS_POLLY", default_polly).lower() == "true"
    if not use_polly and polly_client is None:
        return None

    region = region_name or os.environ.get("AWS_REGION", "ap-south-1")
    client = polly_client or boto3.client("polly", region_name=region)
    lang_code = "hi-IN" if language == "hi" else "en-IN"
    voice_id = os.environ.get("POLLY_VOICE_ID", "Kajal")

    for attempt_voice, engine in ((voice_id, "neural"), ("Aditi", "standard")):
        try:
            resp = client.synthesize_speech(
                Text=text,
                OutputFormat="mp3",
                VoiceId=attempt_voice,
                Engine=engine,
                LanguageCode=lang_code,
            )
            stream = resp.get("AudioStream")
            if stream is not None:
                audio_bytes = stream.read()
                if audio_bytes:
                    return base64.b64encode(audio_bytes).decode("ascii")
        except Exception as exc:
            logger.warning("Polly %s/%s synthesis failed: %s", attempt_voice, engine, exc)

    return None
