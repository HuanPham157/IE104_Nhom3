"""So sánh transcript đọc tiếng Việt (JiWER / Edit Distance) + chấm điểm theo Rubric bài đọc."""

from __future__ import annotations

from array import array
import re
import unicodedata
from typing import Any, Literal, Optional

from app.assessment.schemas import CriterionGrade, GradeRequest, GradeResult

try:
    from jiwer import process_words as _jiwer_process_words
except ImportError:  # pragma: no cover - fallback khi chạy tối giản không có jiwer
    _jiwer_process_words = None

try:
    from pyvi import ViTokenizer as _ViTokenizer
except ImportError:  # pragma: no cover
    _ViTokenizer = None

MAX_ALIGNMENT_TOKENS = 3000
READING_METHODS = {"wer_accuracy", "completion_rate", "azure_accuracy", "azure_fluency"}


def normalize_text(text: str) -> str:
    text = unicodedata.normalize("NFC", text).casefold()
    text = re.sub(r"[^\w\s]", " ", text, flags=re.UNICODE)
    return " ".join(text.split())


def tokenize_vietnamese(
    text: str,
    mode: Literal["syllable", "word"] = "syllable",
) -> list[str]:
    """Chuẩn hóa và tách token theo âm tiết hoặc theo từ ghép tiếng Việt (pyvi)."""
    normalized = normalize_text(text)
    if not normalized:
        return []
    if mode == "word" and _ViTokenizer is not None:
        return _ViTokenizer.tokenize(normalized).split()
    return normalized.split()


def _align_tokens_dp(reference_tokens: list[str], hypothesis_tokens: list[str]) -> list[dict[str, Any]]:
    rows = len(reference_tokens) + 1
    columns = len(hypothesis_tokens) + 1
    costs = [array("I", [0]) * columns for _ in range(rows)]
    for i in range(rows):
        costs[i][0] = i
    for j in range(columns):
        costs[0][j] = j

    for i in range(1, rows):
        for j in range(1, columns):
            sub_cost = 0 if reference_tokens[i - 1] == hypothesis_tokens[j - 1] else 1
            costs[i][j] = min(
                costs[i - 1][j] + 1,
                costs[i][j - 1] + 1,
                costs[i - 1][j - 1] + sub_cost,
            )

    reversed_errors: list[dict[str, Any]] = []
    i = len(reference_tokens)
    j = len(hypothesis_tokens)
    while i > 0 or j > 0:
        if (
            i > 0
            and j > 0
            and reference_tokens[i - 1] == hypothesis_tokens[j - 1]
            and costs[i][j] == costs[i - 1][j - 1]
        ):
            i -= 1
            j -= 1
        elif i > 0 and j > 0 and costs[i][j] == costs[i - 1][j - 1] + 1:
            reversed_errors.append({
                "type": "substitution",
                "reference_token": reference_tokens[i - 1],
                "recognized_token": hypothesis_tokens[j - 1],
                "position": i,
            })
            i -= 1
            j -= 1
        elif i > 0 and costs[i][j] == costs[i - 1][j] + 1:
            reversed_errors.append({
                "type": "deletion",
                "reference_token": reference_tokens[i - 1],
                "recognized_token": None,
                "position": i,
            })
            i -= 1
        else:
            reversed_errors.append({
                "type": "insertion",
                "reference_token": None,
                "recognized_token": hypothesis_tokens[j - 1],
                "position": i + 1,
            })
            j -= 1
    return list(reversed(reversed_errors))


def align_reading_transcript(
    reference: str,
    hypothesis: str,
    tokenizer_mode: Literal["syllable", "word"] = "syllable",
) -> dict[str, Any]:
    """So khớp transcript AI nhận diện với transcript chuẩn, tính WER = (S + D + I) / N và danh sách lỗi."""
    ref_tokens = tokenize_vietnamese(reference, tokenizer_mode)
    hyp_tokens = tokenize_vietnamese(hypothesis, tokenizer_mode)

    if not ref_tokens:
        raise ValueError("Reference transcript cannot be empty")
    if len(ref_tokens) > MAX_ALIGNMENT_TOKENS or len(hyp_tokens) > MAX_ALIGNMENT_TOKENS:
        raise ValueError("Transcript exceeds maximum alignment tokens")

    if _jiwer_process_words is not None and hyp_tokens:
        out = _jiwer_process_words(" ".join(ref_tokens), " ".join(hyp_tokens))
        errors: list[dict[str, Any]] = []
        for chunk in out.alignments[0]:
            if chunk.type == "equal":
                continue
            if chunk.type == "substitute":
                ref_slice = ref_tokens[chunk.ref_start_idx:chunk.ref_end_idx]
                hyp_slice = hyp_tokens[chunk.hyp_start_idx:chunk.hyp_end_idx]
                for idx, (r_tok, h_tok) in enumerate(zip(ref_slice, hyp_slice)):
                    errors.append({
                        "type": "substitution",
                        "reference_token": r_tok,
                        "recognized_token": h_tok,
                        "position": chunk.ref_start_idx + idx + 1,
                    })
            elif chunk.type == "delete":
                for idx in range(chunk.ref_start_idx, chunk.ref_end_idx):
                    errors.append({
                        "type": "deletion",
                        "reference_token": ref_tokens[idx],
                        "recognized_token": None,
                        "position": idx + 1,
                    })
            elif chunk.type == "insert":
                for idx in range(chunk.hyp_start_idx, chunk.hyp_end_idx):
                    errors.append({
                        "type": "insertion",
                        "reference_token": None,
                        "recognized_token": hyp_tokens[idx],
                        "position": chunk.ref_start_idx + 1,
                    })
        substitutions = int(out.substitutions)
        deletions = int(out.deletions)
        insertions = int(out.insertions)
        hits = int(out.hits)
        wer = float(out.wer)
    else:
        errors = _align_tokens_dp(ref_tokens, hyp_tokens)
        substitutions = sum(e["type"] == "substitution" for e in errors)
        deletions = sum(e["type"] == "deletion" for e in errors)
        insertions = sum(e["type"] == "insertion" for e in errors)
        hits = max(0, len(ref_tokens) - substitutions - deletions)
        wer = (substitutions + deletions + insertions) / len(ref_tokens)

    return {
        "tokenizer_mode": tokenizer_mode,
        "wer": round(wer, 4),
        "counts": {
            "hits": hits,
            "substitutions": substitutions,
            "deletions": deletions,
            "insertions": insertions,
            "reference_tokens": len(ref_tokens),
        },
        "errors": errors,
    }


def _segment_location_label(position: int, total_tokens: int) -> str:
    ratio = position / max(1, total_tokens)
    if ratio <= 0.34:
        return "đoạn đầu"
    if ratio <= 0.67:
        return "đoạn giữa"
    return "đoạn cuối"


def grade_reading_answer(request: GradeRequest) -> GradeResult:
    """Chấm bài đọc tiếng Việt dựa trên Whisper transcript + alignment WER + Azure (nếu có) + Rubric động."""
    reference = (request.reference_answer or request.question or "").strip()
    transcript = request.transcript.strip()
    has_speech = bool(transcript)

    if not reference:
        # Không có văn bản mẫu -> đánh dấu cần giảng viên chấm tay
        criteria = [
            CriterionGrade(
                criterion_id=c.id,
                awarded_points=0.0,
                assessment="missing",
                evidence_excerpt="",
                explanation="Chưa có văn bản mẫu để so khớp bài đọc; cần giảng viên chấm trực tiếp.",
            )
            for c in request.criteria
        ]
        return GradeResult(
            criteria=criteria,
            suggested_score=0.0,
            feedback_summary="Câu hỏi đọc chưa có transcript chuẩn nên hệ thống chưa thể chấm tự động.",
            needs_teacher_review=True,
            engine="reading-grader-v1",
            analysis={"mode": "reading", "flags": ["no_reference"], "errors": [], "suggestions": []},
        )

    alignment = align_reading_transcript(reference, transcript, request.tokenizer_mode)
    counts = alignment["counts"]
    total_ref = max(1, counts["reference_tokens"])
    wer = alignment["wer"]

    flags: list[str] = []
    if not has_speech:
        flags.append("empty")
    if request.transcript_confidence is not None and request.transcript_confidence < 0.6:
        flags.append("low_asr_confidence")
    if request.edit_ratio is not None and request.edit_ratio > 0.4:
        flags.append("heavily_edited")

    semantic_criterion_rates: dict[str, float] = {}
    semantic_criteria = [c for c in request.criteria if c.scoring_method == "semantic"]
    if has_speech and semantic_criteria:
        try:
            from app.assessment.config import load_config
            from app.assessment.embeddings import get_embedder
            from app.assessment.rubric_scoring import score_criteria

            cfg = load_config()
            sem_req = request.model_copy(update={"criteria": semantic_criteria})
            for item in score_criteria(sem_req, get_embedder(cfg), cfg):
                if item.criterion:
                    semantic_criterion_rates[item.criterion.id] = max(0.0, min(1.0, item.coverage))
        except Exception:
            pass

    rates: dict[str, Optional[float]] = {
        "wer_accuracy": max(0.0, min(1.0, 1.0 - wer)) if has_speech else 0.0,
        "completion_rate": max(0.0, min(1.0, 1.0 - (counts["deletions"] / total_ref))) if has_speech else 0.0,
        "semantic": max(0.0, min(1.0, 1.0 - wer)) if has_speech else 0.0,
        "manual": None,
    }
    pron_scores = request.pronunciation_scores or {}
    for metric in ("azure_accuracy", "azure_fluency"):
        val = pron_scores.get(metric)
        rates[metric] = max(0.0, min(1.0, float(val) / 100.0)) if isinstance(val, (int, float)) else None

    criterion_grades: list[CriterionGrade] = []
    needs_review = wer > 0.25 or not has_speech or bool(flags)

    for criterion in request.criteria:
        method = criterion.scoring_method
        rate = semantic_criterion_rates.get(criterion.id, rates.get(method)) if method == "semantic" else rates.get(method)
        if rate is None:
            needs_review = True
            awarded = 0.0
            assessment: Literal["correct", "partial", "incorrect", "missing"] = "missing"
            explanation = (
                "Tiêu chí chấm thủ công bởi giảng viên."
                if method == "manual"
                else f"Chưa có dữ liệu đo phát âm ({method}); cần giảng viên nghe audio và chấm trực tiếp."
            )
        else:
            awarded = min(criterion.max_points, max(0.0, round(criterion.max_points * rate, 2)))
            if rate >= 0.85:
                assessment = "correct"
            elif rate >= 0.5:
                assessment = "partial"
            elif rate > 0:
                assessment = "incorrect"
            else:
                assessment = "missing"
            explanation = f"Đạt {round(rate * 100, 1)}% theo phương pháp {method} (WER = {wer:.2%})."

        criterion_grades.append(
            CriterionGrade(
                criterion_id=criterion.id,
                awarded_points=round(awarded, 2),
                assessment=assessment,
                evidence_excerpt=transcript[:180],
                explanation=explanation,
            )
        )

    raw_total = round(sum(item.awarded_points for item in criterion_grades), 2) if criterion_grades else round(
        min(request.max_score, max(0.0, request.max_score * max(0.0, 1.0 - wer))), 2
    )
    suggested_score = min(request.max_score, raw_total)

    suggestions: list[str] = []
    for err in alignment["errors"][:5]:
        loc = _segment_location_label(err["position"], total_ref)
        if err["type"] == "deletion":
            suggestions.append(f'Đọc thiếu từ “{err["reference_token"]}” ở vị trí {err["position"]} ({loc}).')
        elif err["type"] == "insertion":
            suggestions.append(f'Đọc dư từ “{err["recognized_token"]}” ở vị trí {err["position"]} ({loc}).')
        else:
            suggestions.append(
                f'Đọc nhầm “{err["reference_token"]}” thành “{err["recognized_token"]}” ở vị trí {err["position"]} ({loc}).'
            )

    if not has_speech:
        summary = "Chưa nhận diện được lời đọc từ bản ghi âm."
        suggestions.append("Kiểm tra micro, ghi âm rõ hơn rồi nộp lại.")
    elif alignment["errors"]:
        summary = (
            f"Điểm AI đề xuất: {suggested_score:g}/{request.max_score:g} (WER: {wer:.2%}). "
            f"Phát hiện {counts['deletions']} từ thiếu, {counts['insertions']} từ thêm, "
            f"{counts['substitutions']} từ thay thế."
        )
    else:
        summary = f"Điểm AI đề xuất: {suggested_score:g}/{request.max_score:g}. Bản đọc khớp hoàn toàn với transcript chuẩn (WER: 0%)."

    return GradeResult(
        criteria=criterion_grades,
        suggested_score=suggested_score,
        feedback_summary=summary,
        needs_teacher_review=needs_review,
        engine="reading-grader-v1",
        analysis={
            "mode": "reading",
            "flags": flags,
            "wer": wer,
            "tokenizer_mode": alignment["tokenizer_mode"],
            "counts": counts,
            "errors": alignment["errors"],
            "pronunciation_scores": pron_scores,
            "suggestions": suggestions,
        },
    )


if __name__ == "__main__":
    ref = "Hôm nay chúng ta sẽ tìm hiểu về trí tuệ nhân tạo và ứng dụng trong giáo dục."
    hyp = "Hôm nay chúng ta tìm hiểu về trí tuệ nhân tạo và ứng dụng trong giáo dục."
    res = align_reading_transcript(ref, hyp)
    print("WER:", res["wer"], "Counts:", res["counts"], "Errors:", res["errors"])
