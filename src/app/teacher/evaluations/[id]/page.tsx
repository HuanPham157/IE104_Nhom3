import TeacherAssignmentEvaluations from '@/components/TeacherAssignmentEvaluations';

export const metadata = {
  title: 'Đánh giá AI & Chấm điểm - AIOralCheck STUDIO',
  description: 'Thẩm định bài thi vấn đáp âm học AI và công bố điểm cho sinh viên.',
};

export default async function TeacherEvaluationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <TeacherAssignmentEvaluations assignmentId={id} />;
}
