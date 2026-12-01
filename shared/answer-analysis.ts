export type AnswerWarning = {
  code: string;
  message: string;
};

export type AnswerAnalysis = {
  wordCount: number;
  coverage: number | null;
  isThin: boolean;
  warnings: AnswerWarning[];
};

const MIN_ANSWER_WORDS = 8;
const MIN_DURATION_SECONDS = 3;
const LOW_COVERAGE_THRESHOLD = 0.25;

function normalizeWords(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Phân tích nhanh độ dài, độ phủ từ khóa và cảnh báo bài trả lời mỏng (không cần gọi AI). */
export function analyzeAnswer(
  transcript: string | null | undefined,
  referenceAnswer: string | null | undefined,
  audioDurationSeconds?: number | null,
): AnswerAnalysis {
  const answerWords = normalizeWords(transcript);
  const refWords = normalizeWords(referenceAnswer);
  const wordCount = answerWords.length;

  let coverage: number | null = null;
  if (refWords.length > 0) {
    const answerSet = new Set(answerWords);
    const refUnique = new Set(refWords);
    let matched = 0;
    for (const token of refUnique) {
      if (answerSet.has(token)) matched += 1;
    }
    coverage = Math.round((matched / refUnique.size) * 1000) / 1000;
  }

  const warnings: AnswerWarning[] = [];
  if (wordCount === 0) {
    warnings.push({ code: 'empty_transcript', message: 'Chưa nhận diện được lời nói trong bản ghi.' });
  } else if (wordCount < MIN_ANSWER_WORDS) {
    warnings.push({ code: 'too_short', message: `Câu trả lời quá ngắn (${wordCount} từ).` });
  }

  if (typeof audioDurationSeconds === 'number' && audioDurationSeconds > 0 && audioDurationSeconds < MIN_DURATION_SECONDS) {
    warnings.push({ code: 'short_audio', message: `Thời lượng ghi âm quá ngắn (${audioDurationSeconds}s).` });
  }

  if (coverage !== null && coverage < LOW_COVERAGE_THRESHOLD) {
    warnings.push({
      code: 'low_coverage',
      message: `Độ phủ từ khóa so với đáp án chuẩn thấp (${Math.round(coverage * 100)}%).`,
    });
  }

  return {
    wordCount,
    coverage,
    isThin: warnings.length > 0,
    warnings,
  };
}
