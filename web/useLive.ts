import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api.ts";

/**
 * What the server last said, looked up again every few seconds while the tab is visible: the other side may act at any time.
 * An answer to a look that began before the latest action is thrown away, it would show the page as it was before.
 */
export function useLive<T>(path: string, every: number, polling: (state: T) => boolean) {
  const [state, setState] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);

  const act = useCallback(async (work: () => Promise<T>): Promise<boolean> => {
    const mine = ++turn.current;
    setError(null);
    setBusy(true);
    try {
      const next = await work();
      if (mine === turn.current) setState(next);
      return true;
    } catch (err) {
      if (mine === turn.current) setError(err instanceof ApiError ? err : new ApiError("Something went wrong on this page. Reload it and try again.", 0));
      return false;
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, []);

  const on = state !== null && !busy && polling(state);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      const seen = turn.current;
      void api<T>(path).then((next) => { if (seen === turn.current) setState(next); }, () => {});
    }, every);
    return () => clearInterval(timer);
  }, [on, path, every]);

  return { state, error, busy, act };
}
