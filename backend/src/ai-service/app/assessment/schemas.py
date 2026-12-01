"""Hợp đồng /api/grade và /api/grade-reading. Trường cũ giữ nguyên tên/kiểu để tương thích ngược."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

ScoringMethod = Literal[
    "semantic",
    "wer_accuracy",
    "completion_rate",
    "azure_accuracy",
    "azure_fluency",
    "manual",
]


class RubricCriterion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    text: str
    max_points: float
    # Ý cần có do giảng viên ghi sau "=>" trong barem (migration 008). Rỗng = engine tự lấy từ đáp án.
    expected_content: str = ""
    scoring_method: ScoringMethod = "semantic"


class GradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str
    reference_answer: str
    max_score: float
    transcript: str
    criteria: list[RubricCriterion]
    grading_notes: str = ""
    transcript_confidence: Optional[float] = Field(default=None, ge=0, le=1)
    edit_ratio: Optional[float] = Field(default=None, ge=0, le=1)
    reveal_reference: bool = False
    grading_mode: Literal["qa", "reading"] = "qa"
    tokenizer_mode: Literal["syllable", "word"] = "syllable"
    pronunciation_scores: Optional[dict[str, float]] = None


class CriterionGrade(BaseModel):
    model_config = ConfigDict(extra="forbid")

    criterion_id: str
    awarded_points: float
    assessment: Literal["correct", "partial", "incorrect", "missing"]
    evidence_excerpt: str
    explanation: str


class GradeResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    criteria: list[CriterionGrade]
    suggested_score: float
    feedback_summary: str
    needs_teacher_review: bool
    engine: str = ""
    analysis: dict[str, Any] = Field(default_factory=dict)
