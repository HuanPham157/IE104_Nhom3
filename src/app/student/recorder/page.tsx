import StudentRecorder from '@/components/StudentRecorder';

export const metadata = {
  title: 'Kiểm tra Micro & Ghi âm - AIOralCheck',
  description: 'Kiểm tra microphone và chất lượng âm thanh trước khi làm bài.',
};

export default function StudentRecorderPage() {
  return <StudentRecorder />;
}
