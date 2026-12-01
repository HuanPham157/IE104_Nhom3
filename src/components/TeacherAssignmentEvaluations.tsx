'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import TeacherEvaluation, {
  type TeacherEvaluationAnalysis,
  type TeacherEvaluationCriterion,
  type TeacherEvaluationDraft,
  type TeacherQuestionReviewStatus,
  type TeacherTranscriptEvidence,
} from '@/components/TeacherEvaluation';
import TeacherSidebar from '@/components/TeacherSidebar';
import { oralcheckFetch } from '@/lib/oralcheck-client';
import { getCachedProfile } from '@/lib/profile-cache';
import { supabase } from '@/lib/supabase-browser';

interface AttemptAnswerSummary {
  id: string;
  question_id: string;
  status: string;
  submitted_at: string;
}

interface AssignmentAttempt {
  id: string;
  student_id: string;
  student_name: string | null;
  status: string;
  submitted_at: string | null;
  total_score: number | null;
  attempt_index?: number;
  is_best?: boolean;
  answers: AttemptAnswerSummary[];
}

interface AnswerDetailResponse {
  answer: {
    id: string;
    question_id: string;
    status: string;
    submitted_at: string;
    error_message: string | null;
  };
  attempt: {
    id: string;
    status: string;
    total_score: number | null;
  };
  assignment: {
    id: string;
    title: string;
    class_id: string;
    results_published_at: string | null;
  } | null;
  question: {
    id: string;
    content: string;
    reference_answer: string | null;
    grading_mode?: 'qa' | 'reading';
    position: number;
    max_score: number;
    rubric?: Array<{
      id: string;
      criterion_text: string;
      max_points: number;
      position: number;
      scoring_method?: string;
    }>;
  };
  student: { id: string; full_name: string } | null;
  audio_url: string | null;
  grade_review: {
    id: string;
    final_score: number;
    reviewer_feedback: string | null;
    score_modified: boolean;
  } | null;
  transcription: {
    id: string;
    transcript_text: string;
    engine_name: string;
    segments?: Array<{ start_seconds?: number; end_seconds?: number; text?: string }>;
  } | null;
  evaluation: {
    id: string;
    suggested_score: number;
    feedback_summary: string | null;
    needs_teacher_review: boolean;
    analysis_details?: {
      mode?: string;
      wer?: number;
      flags?: string[];
      counts?: { hits?: number; substitutions?: number; deletions?: number; insertions?: number; reference_tokens?: number };
      errors?: Array<{ type?: string; reference_token?: string | null; recognized_token?: string | null; position?: number }>;
      suggestions?: string[];
      pronunciation_scores?: Record<string, number>;
    } | null;
    criteria?: Array<{
      criterion_id: string;
      awarded_points: number;
      assessment: string;
      evidence_excerpt: string | null;
      explanation: string | null;
    }>;
  } | null;
}

const POLL_DELAY_MS = 2000;
const MAX_POLL_ATTEMPTS = 25;

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function buildAiAnalysis(detail: AnswerDetailResponse | null): TeacherEvaluationAnalysis | undefined {
  if (!detail?.evaluation) return undefined;
  const info = detail.evaluation.analysis_details;
  if (!info) {
    return { feedback: detail.evaluation.feedback_summary ?? undefined };
  }
  const strengths: string[] = [];
  const misconceptions: string[] = [];
  const missingPoints: string[] = [];

  if (info.mode === 'reading') {
    if (typeof info.wer === 'number') {
      strengths.push(`WER: ${(info.wer * 100).toFixed(1)}% (${info.counts?.hits ?? 0}/${info.counts?.reference_tokens ?? 0} từ khớp)`);
    }
    if (info.pronunciation_scores?.azure_accuracy !== undefined) {
      strengths.push(`Phát âm chuẩn Azure: ${info.pronunciation_scores.azure_accuracy}/100`);
    }
    if (info.pronunciation_scores?.azure_fluency !== undefined) {
      strengths.push(`Độ trôi chảy Azure: ${info.pronunciation_scores.azure_fluency}/100`);
    }
    for (const s of info.suggestions ?? []) {
      if (s.includes('thiếu')) missingPoints.push(s);
      else misconceptions.push(s);
    }
  } else {
    for (const flag of info.flags ?? []) {
      misconceptions.push(`Cảnh báo hệ thống: ${flag}`);
    }
  }

  return {
    speechConfidence: typeof info.wer === 'number' ? Math.max(0, Math.round((1 - info.wer) * 100)) : undefined,
    strengths: strengths.length ? strengths : undefined,
    misconceptions: misconceptions.length ? misconceptions : undefined,
    missingPoints: missingPoints.length ? missingPoints : undefined,
    feedback: detail.evaluation.feedback_summary ?? undefined,
  };
}

export default function TeacherAssignmentEvaluations({ assignmentId }: { assignmentId: string }) {
  const router = useRouter();
  const [assignmentMeta, setAssignmentMeta] = useState<{ title: string; class_id: string; questionIds: string[] } | null>(null);
  const [attempts, setAttempts] = useState<AssignmentAttempt[]>([]);
  const [attemptIndex, setAttemptIndex] = useState(0);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [detail, setDetail] = useState<AnswerDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [signingOut, setSigningOut] = useState(false);

  const loadAssignmentAndSubmissions = useCallback(async () => {
    const [{ data: assignment }, { data: submissions }] = await Promise.all([
      oralcheckFetch<{ data: { id: string; title: string; class_id: string; questions: Array<{ id: string }> } }>(
        `/api/assignments/${assignmentId}`,
      ),
      oralcheckFetch<{ data: AssignmentAttempt[] }>(`/api/assignments/${assignmentId}/submissions`),
    ]);
    setAssignmentMeta({
      title: assignment.title,
      class_id: assignment.class_id,
      questionIds: (assignment.questions ?? []).map((q) => q.id),
    });
    const nonEmpty = submissions.filter((item) => item.answers?.length > 0);
    setAttempts(nonEmpty);
    setAttemptIndex((prev) => (prev < nonEmpty.length ? prev : 0));
  }, [assignmentId]);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
          router.replace('/login');
          return;
        }
        const profile = await getCachedProfile(session.user.id);
        if (profile.role !== 'teacher' && profile.role !== 'admin') {
          router.replace(profile.role === 'student' ? '/student' : '/login');
          return;
        }
        await loadAssignmentAndSubmissions();
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Không thể tải danh sách bài nộp.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => { active = false; };
  }, [loadAssignmentAndSubmissions, router]);

  const currentAttempt = attempts[attemptIndex] ?? null;
  const orderedAnswers = useMemo(() => {
    if (!currentAttempt) return [];
    const order = assignmentMeta?.questionIds ?? [];
    return [...currentAttempt.answers].sort((a, b) => order.indexOf(a.question_id) - order.indexOf(b.question_id));
  }, [assignmentMeta?.questionIds, currentAttempt]);

  const currentAnswerSummary = orderedAnswers[questionIndex] ?? orderedAnswers[0] ?? null;

  const loadAnswerDetail = useCallback(async (submissionId: string) => {
    setDetailLoading(true);
    try {
      const { data } = await oralcheckFetch<{ data: AnswerDetailResponse }>(`/api/submissions/${submissionId}`);
      setDetail(data);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể tải chi tiết bài làm.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const subId = currentAnswerSummary?.id;
    if (!subId) return;
    let active = true;
    (async () => {
      try {
        const { data } = await oralcheckFetch<{ data: AnswerDetailResponse }>(`/api/submissions/${subId}`);
        if (active) setDetail(data);
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Không thể tải chi tiết bài làm.');
      } finally {
        if (active) setDetailLoading(false);
      }
    })();
    return () => { active = false; };
  }, [currentAnswerSummary?.id]);

  const rubricCriteria: TeacherEvaluationCriterion[] = useMemo(() => {
    if (!detail) return [];
    const rawRubric = detail.question.rubric ?? [];
    const evalCriteria = detail.evaluation?.criteria ?? [];
    if (rawRubric.length === 0) {
      const maxPoints = Number(detail.question.max_score);
      const aiScore = detail.evaluation?.suggested_score;
      const teacherScore = detail.grade_review ? Number(detail.grade_review.final_score) : aiScore;
      return [{
        id: detail.question.id,
        title: 'Điểm tổng thể câu hỏi',
        description: detail.question.grading_mode === 'reading' ? 'Chấm bài đọc tiếng Việt' : 'Chấm vấn đáp ngữ nghĩa',
        maxPoints,
        aiPoints: typeof aiScore === 'number' ? Number(aiScore) : undefined,
        teacherPoints: typeof teacherScore === 'number' ? Number(teacherScore) : undefined,
        feedbackSuggestion: detail.evaluation?.feedback_summary ?? undefined,
      }];
    }

    const aiSum = evalCriteria.reduce((s, item) => s + Number(item.awarded_points), 0);
    return rawRubric.map((criterion) => {
      const matched = evalCriteria.find((item) => item.criterion_id === criterion.id);
      const aiPoints = matched ? Number(matched.awarded_points) : undefined;
      let teacherPoints = aiPoints;
      if (detail.grade_review && aiPoints !== undefined && aiSum > 0) {
        const ratio = Number(detail.grade_review.final_score) / aiSum;
        teacherPoints = Math.min(Number(criterion.max_points), Math.round(aiPoints * ratio * 100) / 100);
      }
      return {
        id: criterion.id,
        title: criterion.criterion_text,
        description: criterion.scoring_method ? `Phương pháp: ${criterion.scoring_method}` : undefined,
        maxPoints: Number(criterion.max_points),
        aiPoints,
        teacherPoints,
        evidence: matched?.evidence_excerpt ?? undefined,
        feedbackSuggestion: matched?.explanation ?? undefined,
      };
    });
  }, [detail]);

  const transcriptEvidence: TeacherTranscriptEvidence[] = useMemo(() => {
    if (!detail?.evaluation?.criteria?.length) return [];
    return detail.evaluation.criteria
      .filter((item) => item.evidence_excerpt?.trim())
      .map((item) => ({
        criterionId: item.criterion_id,
        excerpt: item.evidence_excerpt!,
        needsReview: detail.evaluation?.needs_teacher_review,
      }));
  }, [detail]);

  async function handleReevaluateTranscript(newTranscript: string) {
    if (!detail) return;
    const subId = detail.answer.id;
    await oralcheckFetch(`/api/submissions/${subId}/transcript`, {
      method: 'POST',
      body: JSON.stringify({ transcript_text: newTranscript }),
    });
    await oralcheckFetch(`/api/submissions/${subId}/ai-grade`, { method: 'POST' });

    for (let i = 0; i < MAX_POLL_ATTEMPTS; i += 1) {
      await sleep(POLL_DELAY_MS);
      const { data: statusData } = await oralcheckFetch<{
        data: { status: string; error_message: string | null };
      }>(`/api/submissions/${subId}/status`);
      if (statusData.status === 'ready') break;
      if (statusData.status === 'failed') {
        throw new Error(statusData.error_message ?? 'AI chấm lại thất bại.');
      }
    }
    await loadAnswerDetail(subId);
  }

  async function submitReview(draft: TeacherEvaluationDraft, publishAfter: boolean) {
    if (!detail) return;
    const subId = detail.answer.id;
    const finalScore = Math.round(
      Object.values(draft.criterionScores).reduce((sum, score) => sum + Number(score || 0), 0) * 100,
    ) / 100;
    const aiScore = detail.evaluation?.suggested_score;
    const scoreModified = typeof aiScore === 'number' ? Math.abs(finalScore - Number(aiScore)) > 0.01 : true;
    if (scoreModified && !draft.feedback.trim()) {
      throw new Error('Cần nhập nhận xét khi điều chỉnh điểm khác với đề xuất của AI.');
    }

    await oralcheckFetch(`/api/submissions/${subId}/review`, {
      method: 'POST',
      body: JSON.stringify({
        final_score: finalScore,
        reviewer_feedback: draft.feedback.trim() || null,
        score_modified: scoreModified,
      }),
    });

    if (publishAfter) {
      const { data: pubResult } = await oralcheckFetch<{
        data: { published?: boolean; before_deadline?: boolean; ungraded?: number; in_progress?: number };
      }>(`/api/assignments/${assignmentId}/publish`, { method: 'POST' });
      if (pubResult && pubResult.published === false) {
        if (pubResult.before_deadline) {
          throw new Error('Đã lưu điểm câu này, nhưng chưa thể công bố toàn bài trước hạn nộp.');
        }
        throw new Error(`Đã lưu điểm câu này. Còn ${pubResult.ungraded ?? 0} bài chưa chấm hết nên chưa công bố toàn lớp.`);
      }
    }

    await Promise.all([loadAssignmentAndSubmissions(), loadAnswerDetail(subId)]);
  }

  async function handleSignOut() {
    setSigningOut(true);
    await supabase.auth.signOut({ scope: 'local' });
    router.replace('/login');
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#f8f9fa]">
        <TeacherSidebar currentPage="evaluations" signingOut={signingOut} onSignOut={handleSignOut} />
        <main className="p-8 md:ml-[255px]">
          <p className="text-sm text-gray-500">Đang tải danh sách bài nộp...</p>
        </main>
      </div>
    );
  }

  if (errorMessage && !detail) {
    return (
      <div className="min-h-screen bg-[#f8f9fa]">
        <TeacherSidebar currentPage="evaluations" signingOut={signingOut} onSignOut={handleSignOut} />
        <main className="mx-auto max-w-3xl p-8 md:ml-[255px]">
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
            <p className="font-semibold">Không thể tải trang chấm bài</p>
            <p className="mt-1">{errorMessage}</p>
            <Link href="/teacher/classes" className="mt-4 inline-block rounded-full bg-black px-4 py-2 text-xs font-semibold text-white">
              Quay lại lớp học
            </Link>
          </div>
        </main>
      </div>
    );
  }

  if (!currentAttempt || !currentAnswerSummary) {
    return (
      <div className="min-h-screen bg-[#f8f9fa]">
        <TeacherSidebar currentPage="evaluations" signingOut={signingOut} onSignOut={handleSignOut} />
        <main className="mx-auto max-w-3xl p-8 md:ml-[255px]">
          <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-lg font-bold text-gray-900">{assignmentMeta?.title ?? 'Chấm bài'}</h1>
            <p className="mt-2 text-sm text-gray-500">Chưa có sinh viên nào nộp bài cho bài tập này.</p>
            <Link
              href={assignmentMeta?.class_id ? `/teacher/classes/${assignmentMeta.class_id}` : '/teacher/classes'}
              className="mt-5 inline-flex rounded-full bg-black px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
            >
              ← Quay lại lớp học
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const reviewQuestions = orderedAnswers.map((ans, idx) => ({
    number: idx + 1,
    status: (ans.status === 'ready'
      ? (detail?.answer.id === ans.id && detail.grade_review ? 'published' : 'draft')
      : 'ungraded') as TeacherQuestionReviewStatus,
  }));

  return (
    <div>
      <div className="border-b border-gray-200 bg-white px-6 py-2.5 text-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={assignmentMeta?.class_id ? `/teacher/classes/${assignmentMeta.class_id}` : '/teacher/classes'}
              className="font-semibold text-gray-600 hover:text-black"
            >
              ← Về lớp học
            </Link>
            <span className="text-gray-300">|</span>
            <label htmlFor="student-attempt-select" className="font-semibold text-gray-700">Bài nộp:</label>
            <select
              id="student-attempt-select"
              value={attemptIndex}
              onChange={(event) => {
                setAttemptIndex(Number(event.target.value));
                setQuestionIndex(0);
              }}
              className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs"
            >
              {attempts.map((item, idx) => (
                <option key={item.id} value={idx}>
                  {item.student_name ?? item.student_id} — Lượt {item.attempt_index ?? 1} ({item.status})
                </option>
              ))}
            </select>
          </div>
          {detailLoading && <span className="text-[11px] text-indigo-600">Đang tải chi tiết câu trả lời...</span>}
        </div>
      </div>

      {detail && (
        <TeacherEvaluation
          submissionId={detail.answer.id}
          examId={assignmentId}
          assignmentTitle={detail.assignment?.title ?? assignmentMeta?.title}
          studentName={detail.student?.full_name ?? currentAttempt.student_name ?? 'Sinh viên'}
          studentCode={detail.student?.id.slice(0, 8)}
          submittedAt={new Date(detail.answer.submitted_at).toLocaleString('vi-VN')}
          audioUrl={detail.audio_url ?? undefined}
          transcript={detail.transcription?.transcript_text ?? ''}
          rubricCriteria={rubricCriteria}
          transcriptEvidence={transcriptEvidence}
          suggestedFeedback={detail.grade_review?.reviewer_feedback ?? detail.evaluation?.feedback_summary ?? ''}
          currentQuestionText={detail.question.content}
          reviewProgress={{ currentQuestion: questionIndex + 1, questions: reviewQuestions }}
          onSelectQuestion={(qNum) => setQuestionIndex(Math.max(0, Math.min(orderedAnswers.length - 1, qNum - 1)))}
          classReviewProgress={{
            reviewedSubmissions: attempts.filter((item) => item.status === 'graded').length,
            totalSubmissions: attempts.length,
          }}
          aiAnalysis={buildAiAnalysis(detail)}
          onReevaluateTranscript={handleReevaluateTranscript}
          onSaveReview={(draft) => submitReview(draft, false)}
          onPublishReview={(draft) => submitReview(draft, true)}
          onPreviousSubmission={attemptIndex > 0 ? () => { setAttemptIndex((i) => i - 1); setQuestionIndex(0); } : undefined}
          onNextSubmission={attemptIndex < attempts.length - 1 ? () => { setAttemptIndex((i) => i + 1); setQuestionIndex(0); } : undefined}
        />
      )}
    </div>
  );
}
