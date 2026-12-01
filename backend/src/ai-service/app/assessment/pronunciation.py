"""Đánh giá phát âm Azure AI Speech (vi-VN) có chia đoạn tuần tự theo timestamp cho audio dài."""

from __future__ import annotations

import base64
import io
import json
import os
import re
import wave
from typing import Any, Optional

import httpx

AZURE_METRICS = {
    "azure_accuracy": "AccuracyScore",
    "azure_fluency": "FluencyScore",
}
SAMPLE_RATE = 16000
MAX_CHUNK_SECONDS = 25


def _samples_to_wav_bytes(samples) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "NONE"))
        wav.writeframes((samples * 32768).clip(-32768, 32767).astype("<i2").tobytes())
    return buffer.getvalue()


def split_audio_chunks(total_samples: int, chunk_seconds: int = MAX_CHUNK_SECONDS) -> list[tuple[int, int]]:
    """Chia mảng mẫu âm thanh thành các đoạn liên tiếp <= chunk_seconds, giữ nguyên thứ tự thời gian."""
    if total_samples <= 0:
        return []
    chunk_len = max(SAMPLE_RATE, chunk_seconds * SAMPLE_RATE)
    return [(start, min(total_samples, start + chunk_len)) for start in range(0, total_samples, chunk_len)]


def aggregate_chunk_pronunciation(chunk_results: list[dict[str, Any]]) -> dict[str, Any]:
    """Gộp điểm phát âm từ các đoạn theo trọng số thời lượng để phản ánh đúng toàn bộ bài đọc dài."""
    totals: dict[str, float] = {}
    weights: dict[str, float] = {}

    for chunk in chunk_results:
        duration = max(0.01, float(chunk.get("end_seconds", 0)) - float(chunk.get("start_seconds", 0)))
        for method, value in (chunk.get("scores") or {}).items():
            if isinstance(value, (int, float)):
                totals[method] = totals.get(method, 0.0) + float(value) * duration
                weights[method] = weights.get(method, 0.0) + duration

    aggregated_scores = {
        method: round(totals[method] / weights[method], 2)
        for method in totals
        if weights.get(method, 0.0) > 0
    }
    status = "completed" if len(aggregated_scores) == len(AZURE_METRICS) else ("partial" if aggregated_scores else "no_assessment")
    return {
        "provider": "azure_speech",
        "locale": "vi-VN",
        "status": status,
        "scores": aggregated_scores,
        "chunks": chunk_results,
    }


def _call_azure_chunk(wav_bytes: bytes, reference: str, key: str, region: str) -> dict[str, Any]:
    config = {
        "ReferenceText": reference,
        "GradingSystem": "HundredMark",
        "Granularity": "FullText",
        "Dimension": "Comprehensive",
    }
    encoded = base64.b64encode(json.dumps(config, ensure_ascii=False).encode("utf-8")).decode("ascii")
    try:
        response = httpx.post(
            f"https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1",
            params={"language": "vi-VN", "format": "detailed"},
            headers={
                "Ocp-Apim-Subscription-Key": key,
                "Pronunciation-Assessment": encoded,
                "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
            },
            content=wav_bytes,
            timeout=35,
        )
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPStatusError as exc:
        return {"status": "provider_error", "http_status": exc.response.status_code, "scores": {}}
    except (httpx.RequestError, ValueError):
        return {"status": "provider_error", "scores": {}}

    if not isinstance(payload, dict) or payload.get("RecognitionStatus") != "Success":
        return {"status": "no_assessment", "scores": {}}
    candidates = payload.get("NBest")
    if not isinstance(candidates, list) or not candidates or not isinstance(candidates[0], dict):
        return {"status": "no_assessment", "scores": {}}
    metrics = candidates[0].get("PronunciationAssessment", candidates[0])
    if not isinstance(metrics, dict):
        return {"status": "no_assessment", "scores": {}}

    scores: dict[str, float] = {}
    for method, field in AZURE_METRICS.items():
        score = metrics.get(field)
        if type(score) in (int, float) and 0 <= score <= 100:
            scores[method] = float(score)
    return {"status": "completed" if scores else "no_assessment", "scores": scores}


def _slice_reference_by_timestamps(
    reference_words: list[str],
    segments: Optional[list[dict[str, Any]]],
    start_s: float,
    end_s: float,
    start_ratio: float,
    end_ratio: float,
) -> str:
    """Ưu tiên ánh xạ phần transcript chuẩn theo mật độ lời nói thực tế từ Whisper timestamps."""
    if not reference_words:
        return ""
    if segments:
        timed: list[tuple[float, float, int]] = []
        total_words = 0
        for seg in segments:
            text = str(seg.get("text") or "").strip()
            w_count = len(text.split())
            if w_count <= 0:
                continue
            s_sec = float(seg.get("start_seconds") or 0.0)
            e_sec = max(s_sec + 0.01, float(seg.get("end_seconds") or s_sec + 0.01))
            timed.append((s_sec, e_sec, w_count))
            total_words += w_count

        if total_words > 0:
            before_words = 0.0
            inside_words = 0.0
            for s_sec, e_sec, w_count in timed:
                dur = e_sec - s_sec
                if e_sec <= start_s:
                    before_words += w_count
                elif s_sec >= end_s:
                    continue
                else:
                    overlap_before = max(0.0, min(end_s, start_s) - s_sec)
                    overlap_inside = max(0.0, min(e_sec, end_s) - max(s_sec, start_s))
                    before_words += w_count * (overlap_before / dur)
                    inside_words += w_count * (overlap_inside / dur)

            if inside_words > 0:
                w_start = max(0, min(len(reference_words) - 1, int(len(reference_words) * (before_words / total_words))))
                w_end = max(w_start + 1, min(len(reference_words), int(round(len(reference_words) * ((before_words + inside_words) / total_words)))))
                sliced = " ".join(reference_words[w_start:w_end])
                if sliced:
                    return sliced

    w_start = int(len(reference_words) * start_ratio)
    w_end = max(w_start + 1, int(len(reference_words) * end_ratio))
    return " ".join(reference_words[w_start:w_end]) or " ".join(reference_words)


def assess_pronunciation(
    path: str,
    reference: str,
    segments: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Đánh giá phát âm cho cả audio ngắn và dài (tự động cắt đoạn <= 25s theo timestamps)."""
    base = {"provider": "azure_speech", "locale": "vi-VN", "scores": {}, "chunks": []}
    key = os.getenv("AZURE_SPEECH_KEY", "").strip()
    region = os.getenv("AZURE_SPEECH_REGION", "").strip()
    if not key or not re.fullmatch(r"[a-z0-9-]+", region):
        return {**base, "status": "not_configured"}

    try:
        from faster_whisper.audio import decode_audio
    except ImportError:
        return {**base, "status": "decoder_unavailable"}

    samples = decode_audio(path, sampling_rate=SAMPLE_RATE)
    ranges = split_audio_chunks(len(samples), MAX_CHUNK_SECONDS)
    if not ranges:
        return {**base, "status": "empty_audio"}

    ref_words = reference.split()
    total_len = max(1, len(samples))
    chunk_results: list[dict[str, Any]] = []

    for idx, (start_idx, end_idx) in enumerate(ranges):
        start_s = round(start_idx / SAMPLE_RATE, 3)
        end_s = round(end_idx / SAMPLE_RATE, 3)
        if len(ranges) == 1 or not ref_words:
            chunk_ref = reference
        else:
            chunk_ref = _slice_reference_by_timestamps(
                ref_words,
                segments,
                start_s,
                end_s,
                start_idx / total_len,
                end_idx / total_len,
            )

        wav_bytes = _samples_to_wav_bytes(samples[start_idx:end_idx])
        res = _call_azure_chunk(wav_bytes, chunk_ref, key, region)
        chunk_results.append({
            "chunk_index": idx,
            "start_seconds": start_s,
            "end_seconds": end_s,
            **res,
        })

    return aggregate_chunk_pronunciation(chunk_results)
