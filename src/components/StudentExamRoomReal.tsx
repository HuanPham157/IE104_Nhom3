'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import StudentPageShell from '@/components/StudentPageShell';
import { oralcheckFetch } from '@/lib/oralcheck-client';

interface ExamQuestion {
  id: string;
  content: string;
  grading_mode?: 'qa' | 'reading';
  position: number;
  max_score: number;
  time_limit_seconds: number;
}

interface AnswerVersion {
  id: string;
  question_id: string;
  attempt_number: number;
  is_final: boolean;
  status: string;
  submitted_at: string;
  audio_duration_seconds: number | null;
  audio_url: string | null;
  transcript: string | null;
  original_transcript: string | null;
}

interface AssignmentExamPayload {
  id: string;
  title: string;
  instructions: string | null;
  ends_at: string | null;
  status: string;
  questions: ExamQuestion[];
  my_submission?: {
    attempt_id?: string;
    status?: string;
    deadline_at?: string | null;
    versions?: AnswerVersion[];
    answers?: Array<{
      id: string;
      question_id: string;
      status: string;
      transcript?: string | null;
      original_transcript?: string | null;
      audio_url?: string | null;
    }>;
  } | null;
}

function formatSeconds(sec: number) {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function StudentExamRoomReal({ assignmentId }: { assignmentId: string }) {
  const [assignment, setAssignment] = useState<AssignmentExamPayload | null>(null);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [deadlineAt, setDeadlineAt] = useState<string | null>(null);
  const [versions, setVersions] = useState<AnswerVersion[]>([]);
  const [editedTranscripts, setEditedTranscripts] = useState<Record<string, string>>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedDone, setSubmittedDone] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const recordStartMsRef = useRef<number>(0);

  const loadAssignment = useCallback(async (ensureStarted = false) => {
    const { data } = await oralcheckFetch<{ data: AssignmentExamPayload }>(`/api/assignments/${assignmentId}`);
    let currentAttemptId = data.my_submission?.attempt_id ?? null;
    let currentDeadline = data.my_submission?.deadline_at ?? null;
    const status = data.my_submission?.status;

    if (ensureStarted && !currentAttemptId && data.status === 'published') {
      const started = await oralcheckFetch<{
        data: { attempt_id: string; deadline_at: string | null };
      }>(`/api/assignments/${assignmentId}/start`, { method: 'POST' });
      currentAttemptId = started.data.attempt_id;
      currentDeadline = started.data.deadline_at;
    }

    if (status && status !== 'in_progress') {
      setSubmittedDone(true);
    }

    setAssignment(data);
    setAttemptId(currentAttemptId);
    setDeadlineAt(currentDeadline);

    const loadedVersions = data.my_submission?.versions ?? [];
    setVersions(loadedVersions);
    setEditedTranscripts((prev) => {
      const next = { ...prev };
      for (const ver of loadedVersions) {
        if (ver.transcript && next[ver.id] === undefined) {
          next[ver.id] = ver.transcript;
        }
      }
      return next;
    });
  }, [assignmentId]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await loadAssignment(true);
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Không thể mở phòng làm bài.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [loadAssignment]);

  useEffect(() => {
    if (!deadlineAt) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadlineAt]);

  const remainingDeadlineSec = deadlineAt
    ? Math.max(0, Math.floor((new Date(deadlineAt).getTime() - nowMs) / 1000))
    : null;

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      setRecordSeconds(Math.floor((Date.now() - recordStartMsRef.current) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [recording]);

  const activeQuestion = assignment?.questions[currentIdx] ?? null;

  const questionVersions = useMemo(() => {
    if (!activeQuestion) return [];
    return versions
      .filter((v) => v.question_id === activeQuestion.id)
      .sort((a, b) => a.attempt_number - b.attempt_number);
  }, [activeQuestion, versions]);

  const finalVersionByQuestion = useMemo(() => {
    const map = new Map<string, AnswerVersion>();
    for (const v of versions) {
      if (v.is_final) map.set(v.question_id, v);
    }
    return map;
  }, [versions]);

  const pendingPollingIds = useMemo(
    () => versions
      .filter((v) => v.is_final && (v.status === 'queued' || v.status === 'processing'))
      .map((v) => v.id),
    [versions],
  );

  useEffect(() => {
    if (pendingPollingIds.length === 0) return;
    const timer = window.setInterval(async () => {
      try {
        const updates = await Promise.all(
          pendingPollingIds.map((id) =>
            oralcheckFetch<{
              data: { id: string; status: string; transcript: string | null; original_transcript: string | null };
            }>(`/api/submissions/${id}/status`).then((res) => res.data),
          ),
        );
        setVersions((prev) =>
          prev.map((v) => {
            const u = updates.find((item) => item.id === v.id);
            if (!u) return v;
            return {
              ...v,
              status: u.status,
              transcript: u.transcript ?? v.transcript,
              original_transcript: u.original_transcript ?? v.original_transcript,
            };
          }),
        );
        for (const u of updates) {
          if (u.transcript) {
            setEditedTranscripts((prev) => (prev[u.id] === undefined ? { ...prev, [u.id]: u.transcript! } : prev));
          }
        }
      } catch {
        // Bỏ qua lỗi mạng tạm thời khi polling
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [pendingPollingIds]);

  async function uploadAudioBlob(blob: Blob, fileName: string, durationSec: number) {
    if (!activeQuestion) return;
    setUploading(true);
    setErrorMessage('');
    setStatusMessage('Đang tải file ghi âm lên hệ thống...');
    try {
      const form = new FormData();
      form.append('audio', blob, fileName);
      form.append('question_id', activeQuestion.id);
      form.append('duration_seconds', String(Math.max(1, Math.round(durationSec))));

      const { data } = await oralcheckFetch<{
        data: { id: string; assignment_submission_id: string; deadline_at: string | null; transcription_queued: boolean };
      }>(`/api/assignments/${assignmentId}/answers`, { method: 'POST', body: form });

      setAttemptId(data.assignment_submission_id);
      if (data.deadline_at) setDeadlineAt(data.deadline_at);
      await loadAssignment(false);
      setStatusMessage(
        data.transcription_queued
          ? 'Đã lưu bản ghi âm và gửi AI nhận diện giọng nói (Whisper).'
          : 'Đã lưu bản ghi âm. Bấm "Nhận dạng giọng nói" nếu cần tạo transcript.',
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Tải bản ghi âm thất bại.');
      setStatusMessage('');
    } finally {
      setUploading(false);
    }
  }

  async function startRecording() {
    if (recording || uploading || submittedDone) return;
    setErrorMessage('');
    setStatusMessage('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const elapsed = Math.max(1, Math.round((Date.now() - recordStartMsRef.current) / 1000));
        const finalMime = recorder.mimeType || 'audio/webm';
        const ext = finalMime.includes('ogg') ? 'ogg' : finalMime.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(chunksRef.current, { type: finalMime });
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        void uploadAudioBlob(blob, `answer.${ext}`, elapsed);
      };
      recordStartMsRef.current = Date.now();
      setRecordSeconds(0);
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (error) {
      setErrorMessage(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Bạn chưa cấp quyền Microphone cho trình duyệt.'
          : 'Không thể khởi động micro để ghi âm.',
      );
    }
  }

  function stopRecording() {
    if (!recording || !recorderRef.current) return;
    if (recorderRef.current.state === 'recording') {
      recorderRef.current.stop();
    }
    setRecording(false);
  }

  async function handleFileFallback(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await uploadAudioBlob(file, file.name, 5);
  }

  async function selectVersion(submissionId: string) {
    setErrorMessage('');
    try {
      await oralcheckFetch(`/api/submissions/${submissionId}/select`, { method: 'POST' });
      await loadAssignment(false);
      setStatusMessage('Đã chọn phiên bản này làm câu trả lời chính thức.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không chọn được phiên bản ghi âm.');
    }
  }

  async function requestTranscription(submissionId: string) {
    setErrorMessage('');
    try {
      await oralcheckFetch(`/api/submissions/${submissionId}/transcribe`, { method: 'POST' });
      setVersions((prev) => prev.map((v) => (v.id === submissionId ? { ...v, status: 'queued' } : v)));
      setStatusMessage('Đã gửi yêu cầu nhận diện lại giọng nói.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể gửi yêu cầu nhận diện.');
    }
  }

  async function handleSubmitExam() {
    if (!assignment || !attemptId) return;
    const missing = assignment.questions.filter((q) => !finalVersionByQuestion.has(q.id));
    if (missing.length > 0) {
      setErrorMessage(`Bạn cần ghi âm đầy đủ tất cả câu hỏi (còn thiếu Câu ${missing.map((q) => q.position).join(', ')}).`);
      return;
    }

    const transcriptEdits: Array<{ submission_id: string; transcript_text: string }> = [];
    for (const q of assignment.questions) {
      const selected = finalVersionByQuestion.get(q.id);
      if (!selected) continue;
      const edited = (editedTranscripts[selected.id] ?? '').trim();
      const current = (selected.transcript ?? '').trim();
      if (edited && edited !== current) {
        transcriptEdits.push({ submission_id: selected.id, transcript_text: edited });
      }
    }

    setSubmitting(true);
    setErrorMessage('');
    try {
      await oralcheckFetch(`/api/assignments/${assignmentId}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          assignment_submission_id: attemptId,
          transcripts: transcriptEdits,
        }),
      });
      setSubmittedDone(true);
      setStatusMessage('Đã nộp bài thành công! AI đang xử lý và chấm điểm tự động trong hàng đợi.');
      await loadAssignment(false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Nộp bài chưa thành công.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <StudentPageShell currentPage="recorder" breadcrumb="Phòng làm bài">
        <p className="text-sm text-gray-500">Đang chuẩn bị phòng ghi âm...</p>
      </StudentPageShell>
    );
  }

  if (!assignment || !activeQuestion) {
    return (
      <StudentPageShell currentPage="recorder" breadcrumb="Phòng làm bài">
        <div className="mx-auto max-w-xl rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
          <p className="font-semibold">Không thể mở bài tập</p>
          <p className="mt-1">{errorMessage || 'Bài tập không tồn tại hoặc đã đóng.'}</p>
          <Link href="/student/classes" className="mt-4 inline-block rounded-full bg-black px-4 py-2 text-xs font-semibold text-white">
            Quay lại lớp học
          </Link>
        </div>
      </StudentPageShell>
    );
  }

  const answeredCount = finalVersionByQuestion.size;
  const totalQuestions = assignment.questions.length;

  return (
    <StudentPageShell currentPage="recorder" breadcrumb={assignment.title}>
      <div className="mx-auto max-w-5xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
          <div>
            <Link href={`/student/assignments/${assignmentId}`} className="text-xs font-medium text-gray-500 hover:text-black">
              ← Quay lại đề bài
            </Link>
            <h1 className="mt-1 text-xl font-bold text-gray-900">{assignment.title}</h1>
            <p className="mt-0.5 text-xs text-gray-500">
              Đã hoàn thành {answeredCount}/{totalQuestions} câu hỏi
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {remainingDeadlineSec !== null && (
              <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-2 text-center">
                <span className="block text-[10px] font-semibold uppercase text-gray-500">Thời gian còn lại</span>
                <span className={`font-mono text-base font-bold ${remainingDeadlineSec < 60 ? 'text-red-600' : 'text-gray-900'}`}>
                  {formatSeconds(remainingDeadlineSec)}
                </span>
              </div>
            )}
            {!submittedDone ? (
              <button
                type="button"
                disabled={submitting || recording || uploading}
                onClick={() => void handleSubmitExam()}
                className="rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
              >
                {submitting ? 'Đang nộp bài...' : 'Nộp toàn bộ bài'}
              </button>
            ) : (
              <Link
                href="/student/history"
                className="rounded-full bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Xem lịch sử &amp; Kết quả chấm
              </Link>
            )}
          </div>
        </header>

        {errorMessage && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {errorMessage}
          </p>
        )}
        {statusMessage && (
          <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {statusMessage}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {assignment.questions.map((q, idx) => {
            const hasAnswer = finalVersionByQuestion.has(q.id);
            const active = idx === currentIdx;
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => setCurrentIdx(idx)}
                className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? 'border-black bg-black text-white'
                    : hasAnswer
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                Câu {q.position} {hasAnswer ? '✓' : ''}
              </button>
            );
          })}
        </div>

        <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-4">
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-gray-100 px-2.5 py-1 font-mono text-xs font-bold text-gray-800">
                Câu {activeQuestion.position}
              </span>
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                {activeQuestion.grading_mode === 'reading' ? 'Đọc thành tiếng' : 'Vấn đáp'}
              </span>
            </div>
            <span className="text-xs text-gray-500">
              {activeQuestion.max_score} điểm · Dự kiến {formatSeconds(activeQuestion.time_limit_seconds)}
            </span>
          </div>

          <div className="rounded-xl bg-gray-50 p-4 text-sm leading-relaxed text-gray-900 whitespace-pre-wrap">
            {activeQuestion.content}
          </div>

          {!submittedDone && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 p-4">
              <div className="flex items-center gap-3">
                {!recording ? (
                  <button
                    type="button"
                    disabled={uploading || questionVersions.length >= 5}
                    onClick={() => void startRecording()}
                    className="rounded-full bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {uploading ? 'Đang tải lên...' : 'Bắt đầu ghi âm'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-gray-800"
                  >
                    Dừng &amp; Lưu bản ghi ({formatSeconds(recordSeconds)})
                  </button>
                )}
                <label className="cursor-pointer rounded-full border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                  Tải file âm thanh
                  <input
                    type="file"
                    accept=".webm,.wav,.mp3,.m4a,.ogg,audio/*"
                    disabled={uploading || recording || questionVersions.length >= 5}
                    onChange={(e) => void handleFileFallback(e)}
                    className="sr-only"
                  />
                </label>
              </div>
              <span className="text-xs text-gray-500">Đã lưu {questionVersions.length}/5 bản ghi âm cho câu này</span>
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-sm font-bold text-gray-900">Các bản ghi âm của bạn</h2>
            {questionVersions.length === 0 ? (
              <p className="rounded-xl border border-dashed border-gray-200 p-4 text-xs text-gray-500">
                Chưa có bản ghi âm nào cho câu hỏi này. Hãy bấm “Bắt đầu ghi âm” để trả lời.
              </p>
            ) : (
              questionVersions.map((ver) => (
                <div
                  key={ver.id}
                  className={`rounded-xl border p-4 space-y-3 ${ver.is_final ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200 bg-white'}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-bold text-gray-900">Bản #{ver.attempt_number}</span>
                      {ver.is_final && (
                        <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-semibold text-white">
                          Bản nộp chính thức
                        </span>
                      )}
                      <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[10px] font-medium text-gray-600">
                        {ver.status === 'ready'
                          ? 'Đã xử lý'
                          : ver.status === 'failed'
                            ? 'Lỗi xử lý'
                            : ver.status === 'processing'
                              ? 'AI đang xử lý...'
                              : 'Đang chờ xử lý'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!submittedDone && !ver.is_final && (
                        <button
                          type="button"
                          onClick={() => void selectVersion(ver.id)}
                          className="rounded-full border border-emerald-600 px-3 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50"
                        >
                          Chọn làm bản nộp
                        </button>
                      )}
                      {!submittedDone && (
                        <button
                          type="button"
                          onClick={() => void requestTranscription(ver.id)}
                          className="rounded-full border border-gray-300 px-3 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50"
                        >
                          Nhận dạng giọng nói
                        </button>
                      )}
                    </div>
                  </div>

                  {ver.audio_url && <audio controls src={ver.audio_url} className="w-full" />}

                  {ver.is_final && (
                    <div className="space-y-1.5">
                      <label htmlFor={`transcript-${ver.id}`} className="block text-xs font-semibold text-gray-700">
                        Transcript nhận diện (có thể chỉnh sửa trước khi nộp bài)
                      </label>
                      <textarea
                        id={`transcript-${ver.id}`}
                        rows={3}
                        disabled={submittedDone}
                        value={editedTranscripts[ver.id] ?? ver.transcript ?? ''}
                        onChange={(e) => setEditedTranscripts((prev) => ({ ...prev, [ver.id]: e.target.value }))}
                        placeholder="Chờ AI bóc băng hoặc tự nhập nội dung để bổ sung..."
                        className="w-full rounded-xl border border-gray-200 bg-white p-3 text-xs leading-relaxed focus:border-black focus:outline-none disabled:bg-gray-100"
                      />
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </StudentPageShell>
  );
}
