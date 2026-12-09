"use client";

import { useEffect } from "react";

// Registers the service worker (public/sw.js) in production only, so it never interferes
// with the dev server's hot reloading. The worker handles offline caching and is what makes
// the app installable in Chrome. A few seconds after load, when online, it asks the worker to
// save the pages a reader may want offline (the worker does this at most once a day).
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }
    let timer: number | undefined;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // A few seconds after load, so warming never competes with the first paint.
        timer = window.setTimeout(() => {
          if (navigator.onLine) reg.active?.postMessage("warm");
        }, 5_000);
      })
      .catch(() => {});
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}
