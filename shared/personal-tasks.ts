export const TASK_TITLE_MAX = 120;
export const TASK_NOTES_MAX = 1000;

export type TaskPriority = 'low' | 'normal' | 'high';

export type PersonalTask = {
  id: string;
  title: string;
  is_done: boolean;
  created_at: string;
  notes: string | null;
  due_date: string | null;
  priority: TaskPriority;
  completed_at: string | null;
};
