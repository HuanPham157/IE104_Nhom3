-- =====================================================================
-- 12_reading_assessment.sql — BỔ SUNG CHẤM BÀI ĐỌC (READING + TIMESTAMPS + ANALYSIS)
--
-- Chạy an toàn (idempotent) trên Supabase SQL Editor sau 01..11:
-- 1. Thêm grading_mode cho questions ('qa' | 'reading') và scoring_method cho rubric_criteria.
-- 2. Thêm segments (jsonb) cho transcriptions và analysis_details (jsonb) cho evaluations.
-- 3. Cập nhật views & RPC cho worker + AI chấm bài đọc.
-- =====================================================================

begin;

alter table public.questions
  add column if not exists grading_mode text not null default 'qa'
  check (grading_mode in ('qa', 'reading'));

alter table public.rubric_criteria
  add column if not exists scoring_method text not null default 'semantic'
  check (scoring_method in ('semantic', 'wer_accuracy', 'completion_rate', 'azure_accuracy', 'azure_fluency', 'manual'));

alter table public.transcriptions
  add column if not exists segments jsonb;

alter table public.evaluations
  add column if not exists analysis_details jsonb;

create or replace view public.lecturer_rubric_criteria as
select rc.*
from public.rubric_criteria rc
join public.questions q on q.id = rc.question_id
where public.current_app_role() in ('lecturer', 'admin')
  and public.can_view_assignment(q.assignment_id);

create or replace view public.lecturer_questions as
select q.*
from public.questions q
where public.current_app_role() in ('lecturer', 'admin')
  and public.can_view_assignment(q.assignment_id);

grant select on public.lecturer_rubric_criteria to authenticated;
grant select on public.lecturer_questions to authenticated;
grant select (grading_mode) on public.questions to authenticated;

create or replace function public.get_submission_grading_context(p_student_id uuid, p_submission_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Internal AI service role required';
  end if;
  select jsonb_build_object(
    'question_id', q.id,
    'position', q.position,
    'grading_mode', q.grading_mode,
    'question', q.content,
    'reference_answer', q.reference_answer,
    'max_score', q.max_score,
    'grading_guide', (select g.guide_text from public.assignment_grading_guides g where g.assignment_id = q.assignment_id),
    'criteria', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', rc.id,
          'text', rc.criterion_text,
          'max_points', rc.max_points,
          'scoring_method', rc.scoring_method
        )
        order by rc.position
      )
      from public.rubric_criteria rc where rc.question_id = q.id
    ), '[]'::jsonb)
  ) into v_result
  from public.submissions s
  join public.assignment_submissions ats on ats.id = s.assignment_submission_id
  join public.questions q on q.id = s.question_id and q.assignment_id = ats.assignment_id
  where s.id = p_submission_id
    and s.student_id = p_student_id
    and s.is_final = true
    and s.status = 'processing'
    and ats.status = 'processing';

  if v_result is null then
    raise exception 'Submission not available for grading';
  end if;
  return v_result;
end
$$;

revoke all on function public.get_submission_grading_context(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_submission_grading_context(uuid, uuid) to service_role;

drop function if exists public.worker_save_transcription(uuid, text, text, text);
drop function if exists public.worker_save_transcription(uuid, text, text, text, jsonb);
drop function if exists public.worker_save_transcription(uuid, text, text, text, jsonb, numeric);

create or replace function public.worker_save_transcription(
  p_submission_id uuid,
  p_transcript_text text,
  p_engine_name text,
  p_language_code text,
  p_segments jsonb default null,
  p_confidence_score numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transcription_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Internal worker role required';
  end if;
  if not exists (select 1 from public.submissions where id = p_submission_id and status = 'processing') then
    raise exception 'Submission not available for transcription';
  end if;
  if nullif(btrim(p_transcript_text), '') is null
    or char_length(p_transcript_text) > 50000
    or nullif(btrim(p_engine_name), '') is null
    or char_length(p_engine_name) > 100 then
    raise exception 'Invalid transcript data';
  end if;

  insert into public.transcriptions (submission_id, transcript_text, engine_name, language_code, segments, confidence_score, is_edited, edited_by)
  values (
    p_submission_id,
    btrim(p_transcript_text),
    btrim(p_engine_name),
    nullif(btrim(p_language_code), ''),
    p_segments,
    case when p_confidence_score is not null and p_confidence_score between 0 and 1 then p_confidence_score else null end,
    false,
    null
  )
  returning id into v_transcription_id;

  update public.submissions set status = 'queued', ai_processing_started_at = null where id = p_submission_id;
  return v_transcription_id;
end
$$;

revoke all on function public.worker_save_transcription(uuid, text, text, text, jsonb, numeric) from public, anon, authenticated;
grant execute on function public.worker_save_transcription(uuid, text, text, text, jsonb, numeric) to service_role;

drop function if exists public.save_ai_evaluation(uuid, uuid, text, text, text, text, numeric, text, jsonb, boolean, boolean);
drop function if exists public.save_ai_evaluation(uuid, uuid, text, text, text, text, numeric, text, jsonb, boolean, boolean, jsonb);

create or replace function public.save_ai_evaluation(
  p_student_id uuid,
  p_submission_id uuid,
  p_transcript_text text,
  p_engine_name text,
  p_language_code text,
  p_model_name text,
  p_suggested_score numeric,
  p_feedback_summary text,
  p_criteria jsonb,
  p_is_transcript_edited boolean default false,
  p_needs_teacher_review boolean default true,
  p_analysis_details jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_question_id uuid;
  v_max_score numeric;
  v_transcription_id uuid;
  v_evaluation_id uuid;
  v_sum numeric := 0;
  v_item jsonb;
  v_criterion_id uuid;
  v_max_points numeric;
  v_awarded numeric;
  v_assessment text;
begin
  if auth.role() is distinct from 'service_role'
    or not exists (
      select 1 from public.submissions s
      join public.assignment_submissions ats on ats.id = s.assignment_submission_id
      where s.id = p_submission_id
        and s.student_id = p_student_id
        and s.is_final = true
        and s.status = 'processing'
        and ats.status = 'processing'
    ) then
    raise exception 'Submission not available for AI evaluation';
  end if;

  select q.id, q.max_score into v_question_id, v_max_score
  from public.submissions s
  join public.assignment_submissions ats on ats.id = s.assignment_submission_id
  join public.questions q on q.id = s.question_id and q.assignment_id = ats.assignment_id
  where s.id = p_submission_id;

  if nullif(btrim(p_transcript_text), '') is null
    or char_length(p_transcript_text) > 50000
    or nullif(btrim(p_engine_name), '') is null
    or nullif(btrim(p_model_name), '') is null
    or p_suggested_score is null
    or p_suggested_score < 0
    or p_suggested_score > v_max_score
    or p_criteria is null
    or jsonb_typeof(p_criteria) is distinct from 'array' then
    raise exception 'Invalid AI evaluation data';
  end if;

  select t.id into v_transcription_id
  from public.transcriptions t
  where t.submission_id = p_submission_id
    and btrim(t.transcript_text) = btrim(p_transcript_text)
  order by t.created_at desc
  limit 1;

  if v_transcription_id is null then
    insert into public.transcriptions (
      submission_id, transcript_text, engine_name, language_code,
      is_edited, edited_by
    ) values (
      p_submission_id, btrim(p_transcript_text), btrim(p_engine_name),
      nullif(btrim(p_language_code), ''), coalesce(p_is_transcript_edited, false),
      case when coalesce(p_is_transcript_edited, false) then p_student_id else null end
    ) returning id into v_transcription_id;
  end if;

  insert into public.evaluations (
    submission_id, transcription_id, model_name, suggested_score, feedback_summary,
    needs_teacher_review, analysis_details
  ) values (
    p_submission_id, v_transcription_id, btrim(p_model_name), p_suggested_score,
    nullif(btrim(p_feedback_summary), ''), coalesce(p_needs_teacher_review, true), p_analysis_details
  ) returning id into v_evaluation_id;

  for v_item in select value from jsonb_array_elements(p_criteria)
  loop
    begin
      v_criterion_id := (v_item->>'criterion_id')::uuid;
      v_awarded := (v_item->>'awarded_points')::numeric;
    exception when others then
      raise exception 'Invalid criterion score payload';
    end;
    v_assessment := v_item->>'assessment';
    select rc.max_points into v_max_points
    from public.rubric_criteria rc
    where rc.id = v_criterion_id and rc.question_id = v_question_id;

    if v_max_points is null or v_awarded < 0 or v_awarded > v_max_points
      or v_assessment is null
      or v_assessment not in ('correct', 'partial', 'incorrect', 'missing') then
      raise exception 'Invalid criterion score';
    end if;

    v_sum := v_sum + v_awarded;
    insert into public.evaluation_criterion_scores (
      evaluation_id, criterion_id, awarded_points, assessment,
      evidence_excerpt, explanation
    ) values (
      v_evaluation_id, v_criterion_id, v_awarded, v_assessment,
      nullif(btrim(v_item->>'evidence_excerpt'), ''),
      nullif(btrim(v_item->>'explanation'), '')
    );
  end loop;

  if jsonb_array_length(p_criteria) > 0 and abs(v_sum - p_suggested_score) > 0.01 then
    raise exception 'Suggested score must equal the sum of criterion scores';
  end if;

  update public.submissions
  set status = 'ready', error_message = null, ai_processing_started_at = null
  where id = p_submission_id;

  return jsonb_build_object(
    'evaluation_id', v_evaluation_id,
    'transcription_id', v_transcription_id,
    'suggested_score', p_suggested_score
  );
end
$$;

revoke all on function public.save_ai_evaluation(uuid, uuid, text, text, text, text, numeric, text, jsonb, boolean, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.save_ai_evaluation(uuid, uuid, text, text, text, text, numeric, text, jsonb, boolean, boolean, jsonb) to service_role;

commit;
