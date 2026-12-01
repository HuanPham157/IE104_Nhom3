'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import StudentPageShell from '@/components/StudentPageShell';
import { oralcheckFetch } from '@/lib/oralcheck-client';

interface AssignmentQuestion {
  id: string;
  content: string;
  grading_mode?: 'qa' | 'reading';
  position: number;
  max_score: number;
  time_limit_seconds: number;
}

interface AssignmentDetail {
  id: string;
  class_id: string;
  title: string;
  instructions: string | null;
  starts_at: string | null;
  ends_at: string | null;
  status: 'published' | 'closed' | 'archived';
  my_submission?: {
    attempt_id?: string;
    status?: string;
    official_total_score?: number | null;
    answers?: Array<{ id: string; question_id: string; status: string }>;
  } | null;
  retake?: {
    can_retake?: boolean;
    reason?: string;
    attempts_used?: number;
    max_attempts?: number;
  } | null;
  questions: AssignmentQuestion[];
}

function formatDate(value: string | null) {
  if (!value) return 'Không giới hạn';
  return new Date(value).toLocaleString('vi-VN');
}

export default function StudentAssignmentDetail({ assignmentId }: { assignmentId: string }) {
  const router = useRouter();
  const [assignment, setAssignment] = useState<AssignmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [retaking, setRetaking] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data } = await oralcheckFetch<{ data: AssignmentDetail }>(
          `/api/assignments/${assignmentId}`,
        );
        if (active) setAssignment(data);
      } catch (error) {
        if (active) {
          setErrorMessage(error instanceof Error ? error.message : 'Không thể tải nội dung bài tập.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [assignmentId]);

  async function handleRetake() {
    setRetaking(true);
    setErrorMessage('');
    try {
      await oralcheckFetch(`/api/assignments/${assignmentId}/retake`, { method: 'POST' });
      router.push(`/student/exam/${assignmentId}/room`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể bắt đầu lượt làm lại.');
      setRetaking(false);
    }
  }

  const attemptStatus = assignment?.my_submission?.status;
  const isSubmitted = attemptStatus === 'submitted' || attemptStatus === 'processing' || attemptStatus === 'graded';

  return (
    <StudentPageShell currentPage="classes" breadcrumb={assignment?.title ?? 'Đề bài'}>
      <div className="mx-auto max-w-4xl">
        <Link href="/student/classes" className="text-sm font-medium text-gray-600 hover:text-black">
          ← Quay lại lớp học
        </Link>

        {loading && <p className="mt-6 text-sm text-gray-500">Đang tải đề bài...</p>}
        {errorMessage && (
          <p role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {errorMessage}
          </p>
        )}

        {!loading && assignment && (
          <>
            <header className="mt-5 rounded-2xl border border-gray-200 bg-white p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                  {assignment.status === 'published' ? 'Đã công bố' : 'Đã đóng'}
                </span>
                {attemptStatus && (
                  <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
                    Trạng thái lượt làm: {attemptStatus === 'in_progress' ? 'Đang làm bài' : attemptStatus === 'graded' ? 'Đã chấm điểm' : 'Đã nộp — chờ xử lý AI'}
                  </span>
                )}
              </div>
              <h1 className="mt-4 text-2xl font-bold text-gray-900 sm:text-3xl">{assignment.title}</h1>
              <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-gray-500">Bắt đầu</dt>
                  <dd className="mt-1 font-medium text-gray-800">{formatDate(assignment.starts_at)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500">Hạn nộp</dt>
                  <dd className="mt-1 font-medium text-gray-800">{formatDate(assignment.ends_at)}</dd>
                </div>
              </dl>
              {assignment.instructions && (
                <div className="mt-6 border-t border-gray-100 pt-5">
                  <h2 className="text-sm font-semibold text-gray-900">Hướng dẫn</h2>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-gray-700">{assignment.instructions}</p>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-gray-100 pt-5">
                {!isSubmitted && assignment.status === 'published' && (
                  <>
                    <Link
                      href={`/student/exam/${assignmentId}/room`}
                      className="inline-flex items-center rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-gray-800"
                    >
                      {attemptStatus === 'in_progress' ? 'Tiếp tục làm bài & Ghi âm' : 'Vào phòng ghi âm ngay'}
                    </Link>
                    <Link
                      href={`/student/exam/${assignmentId}`}
                      className="inline-flex items-center rounded-full border border-gray-300 bg-white px-4 py-2.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                    >
                      Kiểm tra micro trước khi thi
                    </Link>
                  </>
                )}
                {isSubmitted && (
                  <Link
                    href="/student/history"
                    className="inline-flex items-center rounded-full bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Xem bài nộp &amp; Kết quả chấm
                  </Link>
                )}
                {isSubmitted && assignment.retake?.can_retake && (
                  <button
                    type="button"
                    disabled={retaking}
                    onClick={() => void handleRetake()}
                    className="inline-flex items-center rounded-full border border-gray-300 bg-white px-4 py-2.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50"
                  >
                    {retaking ? 'Đang tạo lượt mới...' : 'Làm lại bài tập'}
                  </button>
                )}
              </div>
            </header>

            <section className="mt-7">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-gray-900">Nội dung câu hỏi</h2>
                  <p className="mt-1 text-sm text-gray-500">Đáp án tham khảo và rubric của giảng viên không hiển thị.</p>
                </div>
                <span className="text-xs font-medium text-gray-500">{assignment.questions.length} câu hỏi</span>
              </div>

              <ol className="mt-4 space-y-3">
                {assignment.questions.map((question) => (
                  <li key={question.id} className="rounded-xl border border-gray-200 bg-white p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="font-semibold text-gray-900">Câu {question.position}</h3>
                        <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">
                          {question.grading_mode === 'reading' ? 'Đọc thành tiếng' : 'Vấn đáp'}
                        </span>
                      </div>
                      <span className="text-xs text-gray-500">
                        {question.max_score} điểm · {Math.ceil(question.time_limit_seconds / 60)} phút
                      </span>
                    </div>
                    <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-gray-700">{question.content}</p>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      </div>
    </StudentPageShell>
  );
}
