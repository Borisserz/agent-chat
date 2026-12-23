/** Generic cancellable async loader hook with ref-backed callbacks. */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DependencyList,
  type Dispatch,
  type SetStateAction,
} from "react";
import { getErrorMessage } from "../../core/errors";

type Options<T> = {
  enabled?: boolean;
  keepPreviousData?: boolean;
  errorFallback: string;
  onError?: (message: string | null) => void;
  onSuccess?: (data: T) => void;
};

export function useAsyncResource<T>(
  loader: (signal?: AbortSignal) => Promise<T>,
  deps: DependencyList,
  options: Options<T>,
): {
  data: T | null;
  setData: Dispatch<SetStateAction<T | null>>;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const { enabled = true, keepPreviousData = false, errorFallback, onError, onSuccess } = options;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [tick, setTick] = useState(0);

  const loaderRef = useRef(loader);
  const errorFallbackRef = useRef(errorFallback);
  const keepPreviousDataRef = useRef(keepPreviousData);
  const onErrorRef = useRef(onError);
  const onSuccessRef = useRef(onSuccess);
  const lastTickRef = useRef(tick);
  const hasDataRef = useRef(data !== null);
  const pendingResolversRef = useRef<Array<() => void>>([]);

  loaderRef.current = loader;
  errorFallbackRef.current = errorFallback;
  keepPreviousDataRef.current = keepPreviousData;
  onErrorRef.current = onError;
  onSuccessRef.current = onSuccess;
  hasDataRef.current = data !== null;

  const resolvePending = useCallback(() => {
    const resolvers = pendingResolversRef.current;
    if (resolvers.length === 0) return;
    pendingResolversRef.current = [];
    for (const resolve of resolvers) resolve();
  }, []);

  useEffect(() => () => resolvePending(), [resolvePending]);

  useEffect(() => {
    const isManualReload = tick !== lastTickRef.current;
    lastTickRef.current = tick;

    if (!enabled) {
      hasDataRef.current = false;
      setData(null);
      setLoading(false);
      resolvePending();
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const silentReload = isManualReload && keepPreviousDataRef.current && hasDataRef.current;
    if (!silentReload) {
      setLoading(true);
    }
    onErrorRef.current?.(null);

    void loaderRef
      .current(controller.signal)
      .then((next) => {
        if (cancelled) return;
        hasDataRef.current = true;
        setData(next);
        onSuccessRef.current?.(next);
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        if (!isManualReload) {
          hasDataRef.current = false;
          setData(null);
        }
        onErrorRef.current?.(getErrorMessage(err, errorFallbackRef.current));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          resolvePending();
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tick, resolvePending, ...deps]);

  const reload = useCallback((): Promise<void> => {
    return new Promise<void>((resolve) => {
      pendingResolversRef.current.push(resolve);
      setTick((prev) => prev + 1);
    });
  }, []);

  return { data, setData, loading, reload };
}
