import StudentDeviceCheck from '@/components/StudentDeviceCheck';

export const metadata = {
  title: 'Kiểm tra Micro & Chuẩn bị làm bài - AIOralCheck',
  description: 'Kiểm tra thiết bị ghi âm trước khi bắt đầu làm bài.',
};

export default async function StudentExamPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StudentDeviceCheck assignmentId={id} />;
}
