export type AttemptStatus = 'in_progress' | 'submitted' | 'processing' | 'graded';

export type StudentAssignmentItem = {
  id: string;
  title: string;
  class_id: string;
  class_name: string;
  class_code: string;
  starts_at: string | null;
  ends_at: string | null;
  duration_minutes: number | null;
  results_published: boolean;
  attempt_status: AttemptStatus | null;
  submitted_at: string | null;
};
