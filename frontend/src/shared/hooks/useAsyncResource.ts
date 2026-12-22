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
  errorFallback: string;
  onError?: (message: string | null) => void;
  onSuccess?: (data: T) => void;
};

export function useAsyncResource<T>(
  loader: () => Promise<T>,
  deps: DependencyList,
  options: Options<T>,
): {
  data: T | null;
  setData: Dispatch<SetStateAction<T | null>>;
  loading: boolean;
  reload: () => void;
} {
  const { enabled = true, errorFallback, onError, onSuccess } = options;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [tick, setTick] = useState(0);

  const loaderRef = useRef(loader);
  const errorFallbackRef = useRef(errorFallback);
  const onErrorRef = useRef(onError);
  const onSuccessRef = useRef(onSuccess);

  loaderRef.current = loader;
  errorFallbackRef.current = errorFallback;
  onErrorRef.current = onError;
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    if (!enabled) {
      setData(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    onErrorRef.current?.(null);

    void loaderRef
      .current()
      .then((next) => {
        if (cancelled) return;
        setData(next);
        onSuccessRef.current?.(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        onErrorRef.current?.(getErrorMessage(err, errorFallbackRef.current));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tick, ...deps]);

  const reload = useCallback(() => {
    setTick((prev) => prev + 1);
  }, []);

  return { data, setData, loading, reload };
}
