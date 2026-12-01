'use client';

import { useEffect, useMemo, useReducer, useState } from 'react';

type Reader<T> = (signal: AbortSignal) => Promise<T>;

export function useScopedRead<T>(key: string, read: Reader<T> | null, refresh: unknown, fallback: string) {
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  // Results are visible only for the request that owns the current render.
  const request = useMemo(() => ({ key, read, refresh, fallback, attempt }), [key, read, refresh, fallback, attempt]);
  const [result, setResult] = useState<{ request: typeof request; data: T | null; error: string }>();

  useEffect(() => {
    const { read, fallback } = request;
    if (!read) return;
    const controller = new AbortController();
    const publish = (data: T | null, error = '') => {
      if (!controller.signal.aborted) setResult({ request, data, error });
    };
    void read(controller.signal).then(
      data => publish(data),
      (cause: unknown) => publish(null, cause instanceof Error ? cause.message : fallback),
    );
    return () => controller.abort();
  }, [request]);

  const current = result?.request === request ? result : undefined;
  return { data: current?.data ?? null, error: current?.error ?? '', loading: Boolean(read) && !current, retry };
}
