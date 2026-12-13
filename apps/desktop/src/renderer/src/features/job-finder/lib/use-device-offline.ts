import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  window.addEventListener("offline", onChange);
  window.addEventListener("online", onChange);
  return () => {
    window.removeEventListener("offline", onChange);
    window.removeEventListener("online", onChange);
  };
}

// Like Electron's net.isOnline(), this reports a known loss of connectivity.
// A connected device can still fail to reach an individual employer.
function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function useDeviceOffline() {
  return useSyncExternalStore(subscribe, isOffline, isOffline);
}
