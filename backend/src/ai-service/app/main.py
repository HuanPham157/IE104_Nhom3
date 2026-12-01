"""AI service chạy local: speech-to-text (Faster-Whisper có timestamps), đánh giá phát âm (Azure chunked) và chấm rubric QA/Reading."""

from __future__ import annotations

import hmac
import json
import os
from pathlib import Path
import tempfile
from typing import Optional

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile

from app.assessment import GradeRequest, GradeResult, grade_answer
from app.assessment.config import load_config
from app.assessment.pronunciation import assess_pronunciation
from app.speech import transcribe_upload
from app.speech.transcription import ALLOWED_AUDIO_EXTENSIONS, MAX_AUDIO_BYTES

app = FastAPI(title="AI Oral Check AI Service", version="0.3.0")
AI_SERVICE_TOKEN = os.getenv("AI_SERVICE_TOKEN", "")


def verify_service_token(x_ai_service_token: Optional[str]) -> None:
    if not AI_SERVICE_TOKEN or not x_ai_service_token or not hmac.compare_digest(
        AI_SERVICE_TOKEN, x_ai_service_token
    ):
        raise HTTPException(status_code=401, detail="Unauthorized AI service request")


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "faster-whisper",
        "model": os.getenv("WHISPER_MODEL", "small"),
        "grader": load_config().engine_name,
        "modes": ["qa", "reading"],
    }


@app.post("/api/transcribe")
def transcribe(
    audio: UploadFile = File(...),
    language: str = Form("vi"),
    prompt: str = Form(""),
    x_ai_service_token: Optional[str] = Header(default=None),
):
    verify_service_token(x_ai_service_token)
    result = transcribe_upload(audio, language, prompt)
    return {
        "transcript": result.transcript,
        "confidence": result.confidence,
        "dropped_segments": result.dropped_segments,
        "segments": result.segments,
        "words": result.words,
    }


@app.post("/api/pronounce")
def pronounce(
    audio: UploadFile = File(...),
    reference_text: str = Form(...),
    segments_json: str = Form(""),
    x_ai_service_token: Optional[str] = Header(default=None),
):
    verify_service_token(x_ai_service_token)
    extension = Path(audio.filename or "audio.webm").suffix.lower() or ".webm"
    if extension not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Định dạng âm thanh chưa được hỗ trợ.")
    content = audio.file.read(MAX_AUDIO_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Tệp âm thanh đang trống.")
    if len(content) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Tệp âm thanh vượt quá giới hạn 25 MB.")

    segments = None
    if segments_json.strip():
        try:
            parsed = json.loads(segments_json)
            if isinstance(parsed, list):
                segments = [item for item in parsed if isinstance(item, dict)]
        except ValueError:
            segments = None

    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=extension, delete=False) as temp_file:
            temp_file.write(content)
            temp_path = temp_file.name
        return assess_pronunciation(temp_path, reference_text, segments=segments)
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)


def _execute_grade(payload: GradeRequest) -> GradeResult:
    if len(payload.transcript) > 50000 or (payload.grading_mode != "reading" and not payload.transcript.strip()):
        raise HTTPException(status_code=400, detail="Transcript không hợp lệ.")
    if payload.max_score <= 0 or any(item.max_points <= 0 for item in payload.criteria):
        raise HTTPException(status_code=400, detail="Rubric không hợp lệ.")
    if sum(item.max_points for item in payload.criteria) > payload.max_score + 0.01:
        raise HTTPException(status_code=400, detail="Tổng điểm rubric vượt điểm câu hỏi.")

    try:
        result = grade_answer(payload)
    except Exception as error:
        raise HTTPException(status_code=502, detail="Không thể tạo đánh giá AI.") from error

    expected_ids = [item.id for item in payload.criteria]
    limits = {item.id: item.max_points for item in payload.criteria}
    if [item.criterion_id for item in result.criteria] != expected_ids:
        raise HTTPException(status_code=502, detail="Không thể tạo đánh giá AI.")
    if not 0 <= result.suggested_score <= payload.max_score or any(
        not 0 <= item.awarded_points <= limits[item.criterion_id] for item in result.criteria
    ):
        raise HTTPException(status_code=502, detail="Không thể tạo đánh giá AI.")
    if result.criteria and abs(sum(item.awarded_points for item in result.criteria) - result.suggested_score) > 0.01:
        raise HTTPException(status_code=502, detail="Không thể tạo đánh giá AI.")
    return result


@app.post("/api/grade", response_model=GradeResult)
def grade(
    payload: GradeRequest,
    x_ai_service_token: Optional[str] = Header(default=None),
):
    verify_service_token(x_ai_service_token)
    return _execute_grade(payload)


@app.post("/api/grade-reading", response_model=GradeResult)
def grade_reading(
    payload: GradeRequest,
    x_ai_service_token: Optional[str] = Header(default=None),
):
    verify_service_token(x_ai_service_token)
    reading_payload = payload.model_copy(update={"grading_mode": "reading"})
    return _execute_grade(reading_payload)
