import { useCallback, useEffect, useRef, useState } from "react";
import type { MapPoint } from "./map-points";

type Snapshot = {
  point: MapPoint | null;
  source: "device" | "test";
  locating: boolean;
  error: string | null;
};

export function useBrowsingLocation(inDiscovery: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>({
    point: null,
    source: "device",
    locating: false,
    error: null,
  });
  const request = useRef(0);
  const refresh = useCallback(() => {
    const current = ++request.current;
    setSnapshot({ point: null, source: "device", locating: true, error: null });
    function failed(denied: boolean) {
      if (current !== request.current) return;
      setSnapshot({
        point: null,
        source: "device",
        locating: false,
        error: denied
          ? "Location permission was denied. Allow location in your browser, then select Refresh nearby listings."
          : "Your location is unavailable. Check your device settings, then select Refresh nearby listings.",
      });
    }
    if (!navigator.geolocation) return failed(false);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (current !== request.current) return;
        setSnapshot({
          point: { lat: position.coords.latitude, lng: position.coords.longitude },
          source: "device",
          locating: false,
          error: null,
        });
      },
      (error) => failed(error.code === 1),
      { maximumAge: 0, timeout: 10000 },
    );
  }, []);

  useEffect(() => {
    if (inDiscovery && request.current === 0) refresh();
  }, [inDiscovery, refresh]);

  function useTestPoint(point: MapPoint) {
    request.current++;
    setSnapshot({ point, source: "test", locating: false, error: null });
  }
  return { ...snapshot, refresh, useTestPoint };
}
