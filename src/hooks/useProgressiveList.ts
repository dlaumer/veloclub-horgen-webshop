import { useEffect, useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { RecordPage } from "@/lib/adminApi";

/**
 * Loads a (newest-first) PocketBase collection page by page: page 1 is
 * returned as soon as it arrives, so the newest records show up immediately,
 * and the remaining older pages are then pulled in one after another in the
 * background. `data` always holds everything loaded so far (deduplicated by
 * id - a record created between two page requests shifts the boundary and
 * would otherwise show up twice), so search, statistics and exports become
 * complete as soon as the last page has arrived.
 *
 * Polling (`refetchInterval`) re-fetches the pages that are loaded so far.
 */
export function useProgressiveList<T extends { id: string }>(opts: {
  queryKey: readonly unknown[];
  fetchPage: (page: number) => Promise<RecordPage<T>>;
  refetchInterval?: number;
}) {
  const q = useInfiniteQuery({
    queryKey: opts.queryKey,
    queryFn: ({ pageParam }) => opts.fetchPage(pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    refetchInterval: opts.refetchInterval,
  });

  const { hasNextPage, isFetchingNextPage, isFetching, isError, fetchNextPage } = q;
  useEffect(() => {
    // wait for any running (re)fetch so pages are never requested in parallel
    if (hasNextPage && !isFetchingNextPage && !isFetching && !isError) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetching, isError, fetchNextPage]);

  const data = useMemo(() => {
    if (!q.data) return undefined;
    const seen = new Set<string>();
    const out: T[] = [];
    for (const page of q.data.pages) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  }, [q.data]);

  return {
    data,
    isError: q.isError,
    error: q.error,
    isLoading: q.isLoading,
    /** true while older pages are still being loaded */
    loadingMore: !!hasNextPage || isFetchingNextPage,
  };
}
