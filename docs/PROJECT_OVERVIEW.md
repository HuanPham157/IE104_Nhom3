# Tổng Quan Dự Án — OralEval IE104 (AI OralCheck)

Hệ thống **OralEval IE104 (AI OralCheck)** là nền tảng web kiểm tra, đánh giá bài nói/bài đọc và thi vấn đáp tiếng Việt trực tuyến, kết hợp:
- **Frontend**: Next.js App Router (TypeScript, Tailwind CSS)
- **Backend API & Async Worker**: NestJS + hàng đợi PostgreSQL `pg-boss`
- **AI Service (Python / FastAPI)**: Faster-Whisper (Speech-to-Text có timestamps), so khớp transcript tiếng Việt (JiWER / Edit Distance), Sentence Transformers (`keepitreal/vietnamese-sbert`) cho câu hỏi vấn đáp, và Azure AI Speech (`vi-VN`) cho đánh giá phát âm (hỗ trợ cắt đoạn audio dài).
- **Database, Auth & Storage**: Supabase (PostgreSQL + Row Level Security + Supabase Auth + Storage bucket `oral-answers`).

---

## 1. Kiến trúc tổng thể & luồng dữ liệu

```text
[Trình duyệt Next.js :3000]
   │  (Khi cấu hình BACKEND_API_URL, /api/* được rewrite qua Next.js beforeFiles)
   ▼
[NestJS API :4000 (/api/*)] ──(pg-boss queue "answer-processing")──▶ [PostgreSQL Supabase]
                                                                            ▲
[NestJS Worker (worker.ts)] ◀──(claim job bất đồng bộ)─────────────────────┘
   │
   ├── Tải file ghi âm từ Supabase Storage (`oral-answers`)
   ├── Gọi Python AI Service (:8001)
   │      ├── POST /api/transcribe    (Faster-Whisper + word/segment timestamps)
   │      ├── POST /api/pronounce     (Azure AI Speech chunked <= 25s, tùy chọn)
   │      ├── POST /api/grade         (Chấm vấn đáp ngữ nghĩa QA)
   │      └── POST /api/grade-reading (Chấm bài đọc tiếng Việt theo WER & Rubric)
   └── Lưu kết quả qua RPC (`worker_save_transcription`, `save_ai_evaluation`)
```

---

## 2. Chức năng chính của hệ thống

### A. Theo vai trò người dùng
1. **Quản trị viên (`admin`)** — `/admin`, `/admin/approvals`, `/admin/classes`
   - Xem tổng quan hệ thống, quản lý danh sách lớp học và tài khoản người dùng (khóa/mở khóa tài khoản).
   - Duyệt hoặc từ chối yêu cầu mở lớp, yêu cầu hủy lớp và yêu cầu học hàm/học vị của giảng viên.
2. **Giảng viên (`lecturer`)** — `/teacher`, `/teacher/classes`, `/teacher/assignments/create`, `/teacher/evaluations/[id]`
   - Gửi yêu cầu mở lớp mới, quản lý lớp học, xem danh sách thành viên hoặc xóa sinh viên khỏi lớp, gửi yêu cầu hủy lớp.
   - Soạn bài tập vấn đáp (`qa`) hoặc bài đọc (`reading`), thiết lập thời lượng, số lần làm lại (`1–5`), barem/đáp án chuẩn, và rubric chấm điểm động theo từng tiêu chí (`semantic`, `wer_accuracy`, `completion_rate`, `azure_accuracy`, `azure_fluency`, `manual`).
   - Lưu nháp, chỉnh sửa đề, công bố bài tập, nghe lại audio ghi âm của sinh viên, chỉnh sửa transcript, xem điểm & phân tích lỗi từ AI đề xuất, duyệt điểm chính thức (`grade_reviews`), công bố điểm và xem thống kê lớp (`/api/classes/:id/stats`).
3. **Sinh viên (`student`)** — `/student`, `/student/classes`, `/student/exam/[id]`, `/student/history`, `/tasks`
   - Tham gia lớp học bằng mã lớp (`class_code`), xem danh sách bài tập đã công bố và hạn nộp.
   - Kiểm tra micro/thiết bị (`/student/exam/[id]`), vào phòng ghi âm câu trả lời (`/student/exam/[id]/room`), ghi âm nhiều phiên bản và chọn bản nộp chính thức, chỉnh sửa transcript (nếu cần), nộp bài (`POST /api/assignments/:id/submit`).
   - Theo dõi tiến độ xử lý AI (`queued` → `processing` → `ready`), xem lịch sử làm bài và điểm chính thức sau khi giảng viên công bố.
   - Quản lý danh sách công việc cá nhân tại `/tasks` (tiêu đề, ghi chú, hạn chót, mức ưu tiên, trạng thái hoàn thành).

### B. Hệ thống AI chấm điểm (`backend/src/ai-service`)
- **Speech-to-Text (`Faster-Whisper`)**: Lọc nhiễu VAD (`vad_filter=True`), loại ảo giác lặp/im lặng (`_should_drop`), trả về văn bản kèm `segments` và `words` có `start_seconds` / `end_seconds`.
- **Chấm bài đọc tiếng Việt (`reading`)**:
  - Chuẩn hóa NFC, hỗ trợ tách âm tiết hoặc từ ghép tiếng Việt (`pyvi`), đối chiếu transcript chuẩn qua `jiwer` (kèm Edit Distance fallback).
  - Tính $WER = \frac{S + D + I}{N}$, xác định chính xác từng lỗi thiếu từ (`deletion`), thêm từ (`insertion`), nhầm từ (`substitution`) kèm vị trí (đoạn đầu/giữa/cuối) và sinh nhận xét cải thiện.
  - Tính điểm tự động theo đúng cấu hình rubric giảng viên đặt, đánh dấu `needs_teacher_review` khi `WER > 0.25`, thiếu audio, thiếu văn bản mẫu hoặc có tiêu chí chấm tay/thiếu điểm Azure.
- **Đánh giá phát âm cho audio dài (`pronunciation.py`)**: Tự động cắt audio thành các đoạn tuần tự $\le 25\text{s}$ (`SAMPLE_RATE = 16000`), gọi Azure Speech `vi-VN` theo từng đoạn và gộp điểm theo trọng số thời lượng.

---

## 3. Cấu trúc thư mục

```text
IE104_Nhom3/
├── .env.example                 # Mẫu biến môi trường cho Next.js frontend
├── eslint.config.mjs            # Cấu hình ESLint cho Next.js (đã loại trừ backend/)
├── next.config.ts               # Cấu hình Next.js & proxy /api/* sang NestJS
├── package.json                 # Script chạy & dependencies Next.js, Playwright
├── tsconfig.json                # Cấu hình TypeScript gốc (đã loại trừ backend)
├── shared/                      # Kiểu dữ liệu & helper dùng chung cho Backend
│   ├── answer-analysis.ts       # Phân tích nhanh độ dài & độ phủ từ khóa câu trả lời
│   ├── exam-text.ts             # Phân tích barem "tiêu chí => ý cần có" và ghi chú
│   ├── personal-tasks.ts        # Kiểu PersonalTask & giới hạn độ dài trường dữ liệu
│   └── student-agenda.ts        # Kiểu StudentAssignmentItem cho lịch học sinh viên
├── src/                         # Mã nguồn Next.js App Router
│   ├── app/                     # Pages (admin, teacher, student, tasks, login, signup) & API fallback
│   ├── components/              # UI components cho từng vai trò & phòng thi ghi âm
│   └── lib/                     # Supabase browser client, auth helper, API client
├── backend/                     # NestJS Backend API (:4000) + Worker + AI Service
│   ├── .env.example             # Mẫu biến môi trường cho NestJS API & Worker
│   ├── package.json             # Scripts: start:dev, worker:dev, build, typecheck
│   └── src/
│       ├── ai-service/          # FastAPI AI Service (:8001)
│       │   ├── app/
│       │   │   ├── main.py      # /health, /api/transcribe, /api/pronounce, /api/grade, /api/grade-reading
│       │   │   ├── assessment/  # Engine QA, reading_alignment, pronunciation chunking, schemas
│       │   │   └── speech/      # Faster-Whisper STT & kiểm tra chất lượng audio
│       │   ├── scripts/         # Script đánh giá bộ chấm AI
│       │   └── tests/           # test_grading_engine.py, test_reading_grader.py
│       ├── common/              # Auth guard, decorators, HTTP filters, Supabase module, lib
│       ├── config/              # Kiểm tra env & nạp backend/.env
│       ├── integrations/        # AiServiceClient, AsrService, GraderService
│       ├── modules/             # admin, assignments, auth, classes, grading, notifications, profiles, student, submissions, tasks
│       ├── queue/               # Cấu hình hàng đợi pg-boss
│       ├── supabase/migrations/ # Các file SQL idempotent (01..12)
│       └── workers/             # GradingWorker xử lý queue "answer-processing"
├── cheating-api/                # FastAPI microservice độc lập thử nghiệm đọc/phát âm
│   ├── app/                     # routes/ & services/ (asr, text_alignment, pronunciation, rubric, scoring)
│   └── tests/                   # Unit tests Pytest
├── docs/                        # Tài liệu thiết kế, tổng quan và nhật ký chỉnh sửa
├── design/stitch/               # Tài nguyên thiết kế UI gốc
├── public/images/               # Hình ảnh tĩnh
└── tests/                       # Bộ kiểm thử E2E Playwright (*.spec.ts)
```

---

## 4. Hướng dẫn cài đặt và sử dụng nhanh

### Bước 1: Chuẩn bị Database Supabase
1. Mở **Supabase Dashboard → SQL Editor**.
2. Nếu DB mới: chạy lần lượt `backend/src/supabase/migrations/01_tables.sql` đến `11_tasks.sql` và `12_reading_assessment.sql`.
3. Nếu DB đã có sẵn `01..11`: chỉ cần chạy `12_reading_assessment.sql`.

### Bước 2: Tạo 3 file biến môi trường
- **`.env.local`** (từ `.env.example`): điền `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, và `BACKEND_API_URL=http://localhost:4000`.
- **`backend/.env`** (từ `backend/.env.example`): điền `PORT=4000`, `CORS_ORIGINS=http://localhost:3000`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL` (Session pooler cổng `5432`, username dạng `postgres.<project-ref>`), `AI_SERVICE_URL=http://127.0.0.1:8001`, `AI_SERVICE_TOKEN`.
- **`backend/src/ai-service/.env`** (từ `backend/src/ai-service/.env.example`): điền `AI_SERVICE_TOKEN` **trùng với `backend/.env`**, cùng `WHISPER_MODEL=small`, `GRADER_EMBEDDING_MODEL=keepitreal/vietnamese-sbert` (tùy chọn `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`).

### Bước 3: Cài đặt thư viện (lần đầu)
```powershell
# Thư mục gốc (Next.js)
npm install

# Backend NestJS
cd backend
npm ci
cd ..

# Python AI Service
cd backend\src\ai-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
deactivate
cd ..\..\..
```

### Bước 4: Khởi chạy hệ thống (4 cửa sổ PowerShell song song)
1. **AI Service (`:8001`)**: `cd backend\src\ai-service; .\.venv\Scripts\Activate.ps1; uvicorn app.main:app --reload --port 8001 --env-file .env`
2. **Backend API (`:4000`)**: `cd backend; npm run start:dev`
3. **Grading Worker (`pg-boss`)**: `cd backend; npm run worker:dev`
4. **Next.js Web (`:3000`)**: `npm run dev` → mở trình duyệt tại `http://localhost:3000`.

### Bước 5: Lệnh kiểm tra nhanh
- **Health check**: `Invoke-RestMethod http://127.0.0.1:8001/health`, `Invoke-RestMethod http://localhost:4000/api/health`, `Invoke-RestMethod http://localhost:3000/api/health`.
- **Unit test AI đọc**: `cd backend\src\ai-service; .\.venv\Scripts\python.exe -B -m unittest tests/test_reading_grader.py -v`.
- **Typecheck / Lint**:
  - Backend: `cd backend; npm run typecheck`
  - Frontend: `npx eslint .` và `npx tsc --noEmit`
  - E2E Playwright (khi server đang chạy): `npx playwright test --project=chromium`
