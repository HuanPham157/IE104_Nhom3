export type ParsedGuideCriterion = {
  text: string;
  expected: string;
};

export type ParsedQuestionGuide = {
  position: number;
  criteria: ParsedGuideCriterion[];
  notes: string;
};

export type ParsedGradingGuide = {
  generalNotes: string;
  questions: ParsedQuestionGuide[];
};

const QUESTION_HEADER_RE = /^(?:câu|cau|question|bài|bai)\s*(\d+)\b[:.\-\s]*(.*)$/i;
const CRITERION_PREFIX_RE = /^(?:[-*•]+|\d+[.)])\s*/;

/** Phân tích barem chấm theo từng câu hỏi và tách phần "tiêu chí => ý cần có". */
export function parseGradingGuide(guideText: string | null | undefined): ParsedGradingGuide {
  if (!guideText?.trim()) {
    return { generalNotes: '', questions: [] };
  }

  const generalLines: string[] = [];
  const questions: ParsedQuestionGuide[] = [];
  let current: ParsedQuestionGuide | null = null;
  const currentNotes: string[] = [];

  const flushNotes = () => {
    if (current) {
      current.notes = currentNotes.join('\n').trim();
      currentNotes.length = 0;
    }
  };

  for (const rawLine of guideText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const headerMatch = line.match(QUESTION_HEADER_RE);
    if (headerMatch) {
      flushNotes();
      const position = Number(headerMatch[1]);
      current = { position, criteria: [], notes: '' };
      questions.push(current);
      const trailing = headerMatch[2]?.trim();
      if (trailing) currentNotes.push(trailing);
      continue;
    }

    if (!current) {
      generalLines.push(line);
      continue;
    }

    const arrowIndex = line.indexOf('=>');
    if (arrowIndex !== -1) {
      const left = line.slice(0, arrowIndex).replace(CRITERION_PREFIX_RE, '').trim();
      const expected = line.slice(arrowIndex + 2).trim();
      if (left) {
        current.criteria.push({ text: left, expected });
        continue;
      }
    }

    currentNotes.push(line);
  }

  flushNotes();

  return {
    generalNotes: generalLines.join('\n').trim(),
    questions,
  };
}

/** Lấy ghi chú chấm bài áp dụng cho một câu hỏi cụ thể (kèm ghi chú chung nếu có). */
export function gradingNotesForQuestion(
  guideText: string | null | undefined,
  position: number,
): string {
  const parsed = parseGradingGuide(guideText);
  const block = parsed.questions.find((item) => item.position === position);
  return [parsed.generalNotes, block?.notes ?? ''].filter(Boolean).join('\n').trim();
}
