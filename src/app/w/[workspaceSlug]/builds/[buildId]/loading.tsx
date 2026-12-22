import { ContentSkeleton, LoadingState, TableSkeleton } from "@/app/loading-state";

/** A build's pick or assembly list while it is being read (#578), in the width of the printed page. */
export default function BuildListLoading() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-8 print:hidden">
      <LoadingState>
        <div className="space-y-8">
          <ContentSkeleton />
          <TableSkeleton />
        </div>
      </LoadingState>
    </main>
  );
}
