# Nhật Ký Chỉnh Sửa & Khắc Phục Hệ Thống

Tài liệu này tổng hợp các vấn đề đã phát hiện sau khi gộp nhánh Backend/AI (`81f4c67`) cùng toàn bộ các cập nhật cho **AI chấm bài đọc tiếng Việt**, **Worker & Supabase**, **ghép nối Frontend đầy đủ (MediaRecorder, chấm bài, lịch sử)** và **gọn nhẹ phạm vi trước khi bảo vệ**.

---

## 1. Các vấn đề đã phát hiện & cách giải quyết

| STT | Vấn đề trước khi sửa | Giải pháp đã áp dụng |
| --- | --- | --- |
| 1 | `backend/src/ai-service` chỉ mới có engine chấm ngữ nghĩa QA; `reading_alignment.py` mới là stub thử nghiệm và chưa nối vào `engine.py` / `main.py`. | Xây dựng hoàn chỉnh chuẩn hóa/tách từ tiếng Việt (`syllable` & `word` với `pyvi`), so khớp `jiwer` (kèm DP fallback), tính WER, chỉ rõ lỗi thiếu/thêm/thay thế theo vị trí, chấm rubric động (`grade_reading_answer`) và mở endpoint `POST /api/grade-reading`. |
| 2 | Whisper chưa lưu timestamp chi tiết theo đoạn/từ để phục vụ đối chiếu phát âm và giao diện. | Mở rộng `TranscriptionResult` và `POST /api/transcribe` trả thêm `segments` và `words` có `start_seconds`, `end_seconds`, `probability`. |
| 3 | Azure Pronunciation trong `cheating-api` từ chối audio > 30s; `pronunciation.py` chưa tận dụng timestamps Whisper khi cắt đoạn dài. | Tạo `pronunciation.py` trong `ai-service` (`POST /api/pronounce`) cắt đoạn tuần tự $\le 25\text{s}$ và ánh xạ phần transcript chuẩn theo timestamps Whisper (`_slice_reference_by_timestamps`), gộp điểm theo trọng số thời lượng. |
| 4 | Worker chưa truyền `confidence` của Whisper và `edit_ratio` (tỉ lệ sinh viên sửa transcript) sang AI để bật cờ cảnh báo `low_asr_confidence` / `heavily_edited`. | Lưu `p_confidence_score` vào `transcriptions.confidence_score` qua `worker_save_transcription`; `grading.worker.ts` tính `computeWordEditRatio` từ bản gốc Whisper và truyền cùng `confidence` qua `grader.service.ts` sang `/api/grade` & `/api/grade-reading`. |
| 5 | Trong `reading_alignment.py`, tiêu chí `scoring_method="semantic"` lại dùng `1 - wer`, và `_execute_grade` chặn transcript rỗng ngay từ HTTP 400. | Kích hoạt `score_criteria` tính độ phủ ngữ nghĩa thật khi tiêu chí `reading` chọn `semantic`, và cho phép nhánh `reading` nhận transcript rỗng để trả về `0` điểm kèm `needs_teacher_review=True`. |
| 6 | Database Supabase và NestJS Worker chưa lưu `grading_mode`, `scoring_method`, `segments`, `analysis_details`; cột `grading_mode` thiếu quyền `SELECT` cho sinh viên. | Cập nhật `01_tables.sql`, `07_assignments.sql`, `09_grading.sql`, tạo `12_reading_assessment.sql` (kèm `grant select (grading_mode) on public.questions to authenticated`), và cập nhật `asr.service.ts`, `grader.service.ts`, `grading.worker.ts`, `assignments.service.ts`, `class-assignments.service.ts`, `grading.service.ts`. |
| 7 | Thiếu thư mục `shared/` ở gốc dự án, làm NestJS báo 7 lỗi biên dịch (`TS2307`, `TS7006`), và ESLint/TS gốc quét nhầm `backend/`. | Tạo đủ 4 module trong `shared/` (`personal-tasks.ts`, `exam-text.ts`, `answer-analysis.ts`, `student-agenda.ts`); loại trừ `backend/**` trong `eslint.config.mjs` và `tsconfig.json`. |
| 8 | Các trang cốt lõi ở Frontend (`exam/[id]`, `room`, `recorder`, `history`, `evaluations/[id]`) đang bị khóa bởi `DeferredFeatureNotice`; chưa có `MediaRecorder`, `TeacherQuestionBuilder` thiếu `grading_mode`/`scoring_method`, và `oralcheckFetch` ép JSON header lên `FormData`. | Sửa `oralcheck-client.ts` hỗ trợ `FormData`; mở khóa toàn bộ luồng ghi âm/nộp bài sinh viên (`StudentDeviceCheck`, `StudentExamRoomReal`), xem kết quả (`StudentHistoryReal`), soạn đề đọc/vấn đáp (`TeacherQuestionBuilder`) và chấm duyệt điểm (`TeacherAssignmentEvaluations` + `TeacherEvaluation`). |
| 9 | Next.js chưa có proxy tới NestJS; `.env.example` lộ credential mẫu; UI mẫu chứa nhãn "AI Proctoring / Giám sát khuôn mặt" không có thật ở backend. | Cấu hình `beforeFiles` rewrite `/api/:path*` → `BACKEND_API_URL` trong `next.config.ts`; làm sạch `.env.example`; gỡ bỏ toàn bộ nhãn giả "AI Proctoring / cử động mắt / khuôn mặt" khỏi `StudentRecorder.tsx`, `ExamCheck.tsx`, `ExamRoom.tsx`. |

---

## 2. Danh sách đầy đủ các file đã tạo mới & chỉnh sửa

### A. File tạo mới (11 file mã nguồn + 2 file tài liệu)

**AI Service, SQL & `shared/`:**
1. `backend/src/ai-service/app/assessment/pronunciation.py` — Đánh giá phát âm Azure AI Speech (`vi-VN`) cắt đoạn $\le 25\text{s}$ theo timestamps Whisper.
2. `backend/src/ai-service/tests/test_reading_grader.py` — 6 unit test (`unittest`) cho alignment mất từ `"sẽ"`, thêm/thay thế từ, công thức WER, chunking audio dài, timestamp slicing, cờ chất lượng và rubric động.
3. `backend/src/supabase/migrations/12_reading_assessment.sql` — Migration SQL idempotent bổ sung cột, cấp quyền `grading_mode`, cập nhật view và RPC (`get_submission_grading_context`, `worker_save_transcription`, `save_ai_evaluation`).
4. `shared/personal-tasks.ts` — Kiểu `PersonalTask`, `TaskPriority`, `TASK_TITLE_MAX = 120`, `TASK_NOTES_MAX = 1000`.
5. `shared/exam-text.ts` — `parseGradingGuide` và `gradingNotesForQuestion`.
6. `shared/answer-analysis.ts` — `analyzeAnswer` phân tích độ dài, độ phủ từ khóa và cảnh báo bài trả lời mỏng.
7. `shared/student-agenda.ts` — Kiểu `StudentAssignmentItem` và `AttemptStatus`.

**Frontend Next.js Components (mới):**
8. `src/components/StudentDeviceCheck.tsx` — Màn hình kiểm tra micro thực tế bằng `getUserMedia` + `AudioContext`, thu thử audio và gọi `POST /api/assignments/:id/start`.
9. `src/components/StudentExamRoomReal.tsx` — Phòng thi ghi âm `MediaRecorder`, upload `FormData`, chọn tối đa 5 phiên bản, bóc băng Whisper, poll `/status`, sửa transcript và nộp bài.
10. `src/components/StudentHistoryReal.tsx` — Trang lịch sử bài nộp & kết quả chấm điểm từ `GET /api/student/history`.
11. `src/components/TeacherAssignmentEvaluations.tsx` — Component nối `TeacherEvaluation.tsx` vào API thật (`/submissions`, `/transcript`, `/ai-grade`, `/review`, `/publish`).

**Tài liệu (`docs/`):**
12. `docs/PROJECT_OVERVIEW.md` — Tổng quan kiến trúc, chức năng, cấu trúc thư mục và hướng dẫn cài đặt/chạy hệ thống.
13. `docs/CHANGELOG_AI_READING_AND_FIXES.md` — Tài liệu này.

---

### B. File chỉnh sửa (36 file)

**Python AI Service (`backend/src/ai-service/`) & `cheating-api/`:**
1. `backend/src/ai-service/app/speech/transcription.py` — Thêm `segments` và `words` có timestamps.
2. `backend/src/ai-service/app/assessment/schemas.py` — Thêm `ScoringMethod`, `scoring_method`, `grading_mode`, `tokenizer_mode`, `pronunciation_scores`, `analysis`.
3. `backend/src/ai-service/app/assessment/reading_alignment.py` — So khớp WER, cờ `low_asr_confidence`/`heavily_edited`, chấm rubric động và hỗ trợ tiêu chí `semantic`.
4. `backend/src/ai-service/app/assessment/engine.py` — Tự động điều phối bài đọc sang `grade_reading_answer`.
5. `backend/src/ai-service/app/main.py` — Cập nhật `/api/transcribe`, bổ sung `/api/pronounce` (nhận `segments_json`), `/api/grade-reading`, cho phép transcript rỗng ở chế độ `reading`.
6. `backend/src/ai-service/requirements.txt` — Thêm `pyvi>=0.1.1`, `jiwer==4.0.0`, `httpx>=0.27`.
7. `cheating-api/app/services/pronunciation_service.py` — Cắt đoạn $\le 25\text{s}$ cho audio dài > 30s.
8. `cheating-api/requirements.txt` — Thêm `jiwer==4.0.0`, `pyvi>=0.1.1`.

**Supabase SQL Migrations (`backend/src/supabase/migrations/`):**
9. `backend/src/supabase/migrations/01_tables.sql` — Thêm cột mới và cấp quyền `select (grading_mode)` trên `public.questions`.
10. `backend/src/supabase/migrations/07_assignments.sql` — Lưu `grading_mode` và `scoring_method` khi tạo/sửa đề.
11. `backend/src/supabase/migrations/09_grading.sql` — Đồng bộ RPC `get_submission_grading_context`, `worker_save_transcription` (có `p_segments`, `p_confidence_score`), `save_ai_evaluation` (có `p_analysis_details`).

**NestJS Backend & Worker (`backend/src/`):**
12. `backend/src/integrations/asr.service.ts` — Nhận `confidence`, `segments` từ `/api/transcribe` và bổ sung `assessPronunciation` truyền `segments_json`.
13. `backend/src/integrations/grader.service.ts` — Chọn `/api/grade-reading`, truyền `transcript_confidence`, `edit_ratio`, `pronunciation_scores`, nhận `analysis`.
14. `backend/src/workers/grading.worker.ts` — Lưu `confidence_score` & `segments`, tính `computeWordEditRatio`, gọi `assessPronunciation` kèm `segments` và lưu `analysis_details`.
15. `backend/src/modules/assignments/assignments.service.ts` — Nhận/trả `grading_mode` và `scoring_method`.
16. `backend/src/modules/assignments/class-assignments.service.ts` — Nhận `grading_mode` và `scoring_method` khi tạo bài tập.
17. `backend/src/modules/grading/grading.service.ts` — Trả thêm `grading_mode`, `scoring_method`, `segments`, `analysis_details` trong `answerDetail`.

**Frontend Next.js (`src/`) & cấu hình gốc:**
18. `src/lib/oralcheck-client.ts` — Không ép `Content-Type: application/json` khi gửi `FormData`.
19. `src/components/StudentPageShell.tsx` — Mở rộng union type `StudentPage` thêm `'overview' | 'tasks' | 'history' | 'profile'`.
20. `src/components/StudentSidebar.tsx` — Mở khóa điều hướng làm bài ghi âm.
21. `src/components/StudentAssignmentDetail.tsx` — Hiển thị trạng thái bài làm, `grading_mode`, nút vào phòng ghi âm, kiểm tra mic, làm lại bài và xem lịch sử.
22. `src/components/StudentRecorder.tsx` — Gỡ bỏ nhãn "AI Proctoring / khuôn mặt" giả, chuyển sang kiểm tra mic & audio thuần túy.
23. `src/components/ExamCheck.tsx` — Gỡ bỏ nhãn giả "AI Proctoring / mắt & khuôn mặt".
24. `src/components/ExamRoom.tsx` — Gỡ bỏ nhãn giả "AI Proctoring / khuôn mặt / Voiceprint".
25. `src/components/TeacherSidebar.tsx` — Mở khóa mục "Chấm & Duyệt điểm AI".
26. `src/components/TeacherClassDetail.tsx` — Thêm nút "Chấm bài & Duyệt điểm" dẫn sang `/teacher/evaluations/[id]`.
27. `src/components/TeacherQuestionBuilder.tsx` — Thêm chọn `grading_mode`, quản lý nhiều tiêu chí rubric với `scoring_method` và nút mẫu `30/40/20/10`.
28. `src/app/student/exam/[id]/page.tsx` — Gắn `StudentDeviceCheck`.
29. `src/app/student/exam/[id]/room/page.tsx` — Gắn `StudentExamRoomReal`.
30. `src/app/student/history/page.tsx` — Gắn `StudentHistoryReal`.
31. `src/app/student/recorder/page.tsx` — Gắn `StudentRecorder`.
32. `src/app/teacher/evaluations/[id]/page.tsx` — Gắn `TeacherAssignmentEvaluations`.
33. `next.config.ts` — Thêm rewrite `beforeFiles` `/api/:path*` → `BACKEND_API_URL`.
34. `.env.example` — Xóa key/mật khẩu lộ và thêm `BACKEND_API_URL=`.
35. `eslint.config.mjs` — Thêm `"backend/**"` vào `globalIgnores`.
36. `tsconfig.json` — Thêm `"backend"` vào `exclude`.

---

## 3. Trạng thái kiểm thử & lưu ý triển khai

- **Python AI (`backend/src/ai-service/.venv`)**: `.\.venv\Scripts\python.exe -B -m unittest tests/test_reading_grader.py -v` → **6/6 test PASS (`OK`)**; `ast.parse` toàn bộ `.py` → **`AST_OK`**.
- **Backend NestJS (`backend/`)**: `.\node_modules\.bin\tsc --noEmit -p tsconfig.json --incremental false` → **0 lỗi**.
- **Frontend Next.js & Root**: `.\node_modules\.bin\eslint .` → **0 lỗi** (9 warning sẵn có ở component cũ); `.\node_modules\.bin\tsc --noEmit --incremental false` → **0 lỗi**.
- **Việc cần làm thêm trên máy cá nhân**:
  1. Chạy lại [12_reading_assessment.sql](../backend/src/supabase/migrations/12_reading_assessment.sql) trong **Supabase SQL Editor** để áp dụng cột `grading_mode` (quyền `SELECT`), `p_confidence_score` và các RPC mới nhất.
  2. *(Tùy chọn dọn repo trước khi nộp/push)* Xóa thư mục thử nghiệm `cheating-api/` và 4 script thử nghiệm trong `backend/src/ai-service/` (`check_webcam.py`, `test-face.jpg`, `check_reading.py`, `check_ai104_sources.py`).
  3. Đảm bảo `.env.local` ở thư mục gốc có `BACKEND_API_URL=http://localhost:4000` và chạy `npm run build` (cả thư mục gốc lẫn `backend/`) ngoài sandbox để xác nhận bản build cuối.
