import { Injectable } from '@nestjs/common';
import { env } from '../config/env';
import { AiServiceClient, AiServiceError } from './ai-service.client';

export type AsrSegment = {
  start_seconds?: number;
  end_seconds?: number;
  text?: string;
  probability?: number;
};

export type AsrResult = {
  transcript: string;
  engine: string;
  confidence: number | null;
  segments?: AsrSegment[];
};

export type PronunciationResult = {
  status?: string;
  scores?: Record<string, number>;
};

/** Chuyển giọng nói thành văn bản và đánh giá phát âm qua ai-service. */
@Injectable()
export class AsrService {
  constructor(private readonly ai: AiServiceClient) {}

  async transcribe(audio: Blob, fileName: string, options: { language?: string; prompt?: string } = {}): Promise<AsrResult> {
    const form = new FormData();
    form.append('audio', audio, fileName);
    form.append('language', options.language ?? 'vi');
    // Gợi ý ngữ cảnh cho Whisper bằng nội dung câu hỏi.
    if (options.prompt) form.append('prompt', options.prompt.slice(0, 500));

    const result = await this.ai.post<{ transcript?: unknown; confidence?: unknown; segments?: AsrSegment[] }>('/api/transcribe', form, 180_000);
    if (typeof result.transcript !== 'string') throw new AiServiceError('Dịch vụ Speech-to-Text không xử lý được audio');
    const transcript = result.transcript.trim();
    if (!transcript) {
      throw new AiServiceError('Không nghe thấy lời nói trong bản ghi. Kiểm tra micro rồi ghi lại, hoặc tự gõ nội dung.');
    }
    const confidence = typeof result.confidence === 'number' ? result.confidence : null;
    const segments = Array.isArray(result.segments) ? result.segments : undefined;
    return { transcript, engine: `faster-whisper-${env().WHISPER_MODEL}`, confidence, segments };
  }

  async assessPronunciation(
    audio: Blob,
    fileName: string,
    referenceText: string,
    segments?: AsrSegment[],
  ): Promise<PronunciationResult> {
    if (!referenceText.trim()) return { status: 'missing_reference', scores: {} };
    const form = new FormData();
    form.append('audio', audio, fileName);
    form.append('reference_text', referenceText.slice(0, 10000));
    if (segments?.length) {
      form.append('segments_json', JSON.stringify(segments));
    }
    return this.ai.post<PronunciationResult>('/api/pronounce', form, 180_000);
  }
}
