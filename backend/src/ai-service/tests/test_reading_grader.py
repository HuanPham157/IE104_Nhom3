"""Unit tests cho AI chấm bài đọc tiếng Việt (alignment WER, chunking audio dài, rubric động)."""

from __future__ import annotations

from pathlib import Path
import sys
import unittest

AI_SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

from app.assessment import GradeRequest, RubricCriterion, grade_answer  # noqa: E402
from app.assessment.pronunciation import (  # noqa: E402
    SAMPLE_RATE,
    _slice_reference_by_timestamps,
    aggregate_chunk_pronunciation,
    split_audio_chunks,
)
from app.assessment.reading_alignment import align_reading_transcript, grade_reading_answer  # noqa: E402


class ReadingGraderTest(unittest.TestCase):
    def test_vietnamese_deletion_se_and_wer_formula(self):
        reference = "Hôm nay chúng ta sẽ tìm hiểu về trí tuệ nhân tạo và ứng dụng trong giáo dục."
        hypothesis = "Hôm nay chúng ta tìm hiểu về trí tuệ nhân tạo và ứng dụng trong giáo dục."

        result = align_reading_transcript(reference, hypothesis)

        self.assertEqual(result["counts"]["reference_tokens"], 18)
        self.assertEqual(result["counts"]["deletions"], 1)
        self.assertEqual(result["counts"]["substitutions"], 0)
        self.assertEqual(result["counts"]["insertions"], 0)
        self.assertEqual(result["wer"], round(1 / 18, 4))
        self.assertEqual(
            result["errors"],
            [{"type": "deletion", "reference_token": "sẽ", "recognized_token": None, "position": 5}],
        )

    def test_substitution_and_insertion_detection(self):
        reference = "Thuật toán xử lý ngôn ngữ"
        hypothesis = "Thuật toán rất xử lý nhân ngữ"

        result = align_reading_transcript(reference, hypothesis)

        self.assertEqual(result["counts"]["insertions"], 1)
        self.assertEqual(result["counts"]["substitutions"], 1)
        self.assertEqual(result["counts"]["deletions"], 0)
        self.assertEqual(result["wer"], round(2 / 6, 4))
        error_types = [item["type"] for item in result["errors"]]
        self.assertIn("insertion", error_types)
        self.assertIn("substitution", error_types)

    def test_long_audio_chunk_splitting_and_duration_weighted_aggregation(self):
        # 70 giây ở 16 kHz -> 3 đoạn (25s, 25s, 20s)
        chunks = split_audio_chunks(70 * SAMPLE_RATE, chunk_seconds=25)
        self.assertEqual(
            chunks,
            [(0, 25 * SAMPLE_RATE), (25 * SAMPLE_RATE, 50 * SAMPLE_RATE), (50 * SAMPLE_RATE, 70 * SAMPLE_RATE)],
        )

        aggregated = aggregate_chunk_pronunciation([
            {"start_seconds": 0.0, "end_seconds": 25.0, "scores": {"azure_accuracy": 80.0, "azure_fluency": 90.0}},
            {"start_seconds": 25.0, "end_seconds": 50.0, "scores": {"azure_accuracy": 60.0, "azure_fluency": 70.0}},
            {"start_seconds": 50.0, "end_seconds": 70.0, "scores": {"azure_accuracy": 90.0, "azure_fluency": 85.0}},
        ])
        expected_acc = round((80.0 * 25 + 60.0 * 25 + 90.0 * 20) / 70, 2)
        expected_flu = round((90.0 * 25 + 70.0 * 25 + 85.0 * 20) / 70, 2)
        self.assertEqual(aggregated["status"], "completed")
        self.assertEqual(aggregated["scores"]["azure_accuracy"], expected_acc)
        self.assertEqual(aggregated["scores"]["azure_fluency"], expected_flu)

    def test_dynamic_reading_rubric_weighted_scoring(self):
        # 10 từ: sai 1 từ (thay thế), không thiếu từ -> WER = 10% (nội dung 9.0/10), hoàn thành 10.0/10
        request = GradeRequest(
            question="Đọc đoạn văn sau",
            reference_answer="Một hai ba bốn năm sáu bảy tám chín mười",
            max_score=10.0,
            transcript="Một hai ba bốn năm sáu bảy tám chín hai",
            grading_mode="reading",
            pronunciation_scores={"azure_accuracy": 80.0, "azure_fluency": 85.0},
            criteria=[
                RubricCriterion(id="c1", text="Độ chính xác nội dung (30%)", max_points=3.0, scoring_method="wer_accuracy"),
                RubricCriterion(id="c2", text="Phát âm (40%)", max_points=4.0, scoring_method="azure_accuracy"),
                RubricCriterion(id="c3", text="Độ trôi chảy (20%)", max_points=2.0, scoring_method="azure_fluency"),
                RubricCriterion(id="c4", text="Hoàn thành bài đọc (10%)", max_points=1.0, scoring_method="completion_rate"),
            ],
        )

        graded = grade_reading_answer(request)

        # 9*0.3 + 8*0.4 + 8.5*0.2 + 10*0.1 = 2.7 + 3.2 + 1.7 + 1.0 = 8.6
        self.assertEqual([item.awarded_points for item in graded.criteria], [2.7, 3.2, 1.7, 1.0])
        self.assertEqual(graded.suggested_score, 8.6)
        self.assertFalse(graded.needs_teacher_review)
        self.assertEqual(graded.analysis["mode"], "reading")
        self.assertEqual(graded.analysis["wer"], 0.1)

    def test_missing_pronunciation_scores_require_teacher_review(self):
        request = GradeRequest(
            question="Đọc đoạn văn",
            reference_answer="Hôm nay chúng ta sẽ tìm hiểu",
            max_score=10.0,
            transcript="Hôm nay chúng ta tìm hiểu",
            grading_mode="reading",
            criteria=[
                RubricCriterion(id="c1", text="Nội dung", max_points=5.0, scoring_method="wer_accuracy"),
                RubricCriterion(id="c2", text="Phát âm", max_points=5.0, scoring_method="azure_accuracy"),
            ],
        )

        graded = grade_answer(request)

        self.assertTrue(graded.needs_teacher_review)
        self.assertEqual(graded.criteria[1].awarded_points, 0.0)
        self.assertEqual(graded.criteria[1].assessment, "missing")
        self.assertTrue(any("sẽ" in s for s in graded.analysis["suggestions"]))

    def test_timestamp_reference_slicing_and_quality_flags(self):
        ref_words = ["một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám"]
        # Sinh viên im lặng 10s đầu, nói 6 từ trong đoạn 1 (10-25s) và 2 từ ở đoạn 2 (25-35s)
        segments = [
            {"start_seconds": 10.0, "end_seconds": 25.0, "text": "một hai ba bốn năm sáu"},
            {"start_seconds": 25.0, "end_seconds": 35.0, "text": "bảy tám"},
        ]
        chunk1_ref = _slice_reference_by_timestamps(ref_words, segments, 0.0, 25.0, 0.0, 25.0 / 35.0)
        chunk2_ref = _slice_reference_by_timestamps(ref_words, segments, 25.0, 35.0, 25.0 / 35.0, 1.0)
        self.assertEqual(chunk1_ref, "một hai ba bốn năm sáu")
        self.assertEqual(chunk2_ref, "bảy tám")

        flagged = grade_reading_answer(
            GradeRequest(
                question="Đọc",
                reference_answer="một hai ba bốn",
                max_score=10.0,
                transcript="một hai ba bốn",
                grading_mode="reading",
                transcript_confidence=0.45,
                edit_ratio=0.75,
                criteria=[RubricCriterion(id="c1", text="Nội dung", max_points=10.0, scoring_method="wer_accuracy")],
            )
        )
        self.assertTrue(flagged.needs_teacher_review)
        self.assertIn("low_asr_confidence", flagged.analysis["flags"])
        self.assertIn("heavily_edited", flagged.analysis["flags"])


if __name__ == "__main__":
    unittest.main()
