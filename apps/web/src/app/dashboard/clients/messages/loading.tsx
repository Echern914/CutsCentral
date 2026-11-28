import { PageSkeleton } from "../../_components/PageSkeleton";

export default function MessagesLoading() {
  return <PageSkeleton maxW="max-w-2xl" titleWidth="w-48" rows={4} />;
}
