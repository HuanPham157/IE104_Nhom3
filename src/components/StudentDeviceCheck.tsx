'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import StudentPageShell from '@/components/StudentPageShell';
import { oralcheckFetch } from '@/lib/oralcheck-client';

export default function StudentDeviceCheck({ assignmentId }: { assignmentId: string }) {
  const router = useRouter();
  const [title, setTitle] = useState('Kiểm tra micro trước khi làm bài');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micReady, setMicReady] = useState(false);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const [testingSample, setTestingSample] = useState(false);
  const [starting, setStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    let active = true;
    oralcheckFetch<{ data: { title: string } }>(`/api/assignments/${assignmentId}`)
      .then(({ data }) => {
        if (active && data?.title) setTitle(data.title);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [assignmentId]);

  useEffect(() => () => {
    stream?.getTracks().forEach((track) => track.stop());
    if (sampleUrl) URL.revokeObjectURL(sampleUrl);
  }, [sampleUrl, stream]);

  useEffect(() => {
    if (!stream) return;
    const AudioCtx = window.AudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    source.connect(analyser);
    const buf = new Uint8Array(analyser.frequencyBinCount);
    let raf = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i += 1) {
        peak = Math.max(peak, Math.abs(buf[i] - 128) / 64);
      }
      setMicLevel(Math.min(100, Math.round(peak * 100)));
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      source.disconnect();
      void ctx.close();
    };
  }, [stream]);

  async function enableMicrophone() {
    setErrorMessage('');
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      setStream(media);
      setMicReady(true);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        setErrorMessage('Trình duyệt chưa được cấp quyền Microphone. Vui lòng cho phép rồi thử lại.');
      } else {
        setErrorMessage('Không tìm thấy thiết bị Microphone hoặc đang bị ứng dụng khác chiếm dụng.');
      }
    }
  }

  function recordTestSample() {
    if (!stream || testingSample) return;
    setErrorMessage('');
    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(stream);
    recorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      setSampleUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
      setTestingSample(false);
    };
    setTestingSample(true);
    recorder.start();
    window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, 3500);
  }

  async function startExam() {
    setStarting(true);
    setErrorMessage('');
    try {
      await oralcheckFetch(`/api/assignments/${assignmentId}/start`, { method: 'POST' });
      stream?.getTracks().forEach((track) => track.stop());
      router.push(`/student/exam/${assignmentId}/room`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể bắt đầu bài làm.');
      setStarting(false);
    }
  }

  return (
    <StudentPageShell currentPage="recorder" breadcrumb="Kiểm tra Micro">
      <div className="mx-auto max-w-3xl space-y-5">
        <Link href={`/student/assignments/${assignmentId}`} className="text-sm font-medium text-gray-600 hover:text-black">
          ← Quay lại đề bài
        </Link>

        <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
          <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
            Chuẩn bị thiết bị ghi âm
          </span>
          <h1 className="mt-3 text-2xl font-bold text-gray-900">{title}</h1>
          <p className="mt-2 text-sm text-gray-600">
            Hệ thống sử dụng micro trình duyệt để ghi âm câu trả lời và chuyển thành văn bản bằng AI. Hãy kiểm tra âm lượng trước khi vào phòng làm bài.
          </p>

          {errorMessage && (
            <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {errorMessage}
            </p>
          )}

          <div className="mt-6 space-y-4 rounded-2xl border border-gray-200 bg-gray-50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-900">Trạng thái Microphone</h2>
                <p className="text-xs text-gray-500">
                  {micReady ? 'Micro đã kết nối và sẵn sàng ghi âm.' : 'Chưa kết nối micro.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!micReady ? (
                  <button
                    type="button"
                    onClick={() => void enableMicrophone()}
                    className="rounded-full bg-black px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
                  >
                    Bật &amp; kiểm tra Micro
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={testingSample}
                    onClick={recordTestSample}
                    className="rounded-full border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-100 disabled:opacity-50"
                  >
                    {testingSample ? 'Đang thu thử 3.5s...' : 'Thu âm thử 3.5 giây'}
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs text-gray-600">
                <span>Mức tín hiệu đầu vào</span>
                <span>{micLevel}%</span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-gray-200">
                <div className="h-full bg-emerald-500 transition-all" style={{ width: `${micLevel}%` }} />
              </div>
            </div>

            {sampleUrl && (
              <div className="pt-2">
                <p className="mb-1 text-xs font-medium text-gray-700">Nghe lại đoạn thu thử:</p>
                <audio controls src={sampleUrl} className="w-full" />
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button
              type="button"
              disabled={starting}
              onClick={() => void startExam()}
              className="rounded-full bg-black px-6 py-2.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
            >
              {starting ? 'Đang mở phòng làm bài...' : 'Bắt đầu làm bài & Vào phòng ghi âm'}
            </button>
          </div>
        </section>
      </div>
    </StudentPageShell>
  );
}
