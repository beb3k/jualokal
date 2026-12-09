import { useEffect, useState } from "react";

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export function useInboxValue<T>(load: () => Promise<Result<T>>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const response = await load();
        if (!active) return;
        if (!response.ok) throw new Error(response.message);
        setValue(response.value);
        setError("");
      } catch (err) {
        if (active) {
          setValue(null);
          setError(err instanceof Error ? err.message : "Could not load Messages.");
        }
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [attempt, load]);
  return { value, error, retry: () => setAttempt(attempt => attempt + 1) };
}
