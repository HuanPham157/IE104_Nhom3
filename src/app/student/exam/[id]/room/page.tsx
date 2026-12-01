import StudentExamRoomReal from '@/components/StudentExamRoomReal';

export const metadata = {
  title: 'Phòng Ghi Âm & Nộp Bài - AIOralCheck',
  description: 'Ghi âm câu trả lời trực tiếp, xem transcript và nộp bài chấm AI.',
};

export default async function ExamRoomPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StudentExamRoomReal assignmentId={id} />;
}
