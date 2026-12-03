"use client";

import { useSettings } from "@/components/settings/SettingsProvider";
import type { CSSProperties, ReactNode } from "react";

// Scales the whole interface by the reader's chosen text size, the way browser zoom does:
// text, spacing, and images grow together and the layout reflows. Uses the size saved for
// this device class (phone or computer), so each keeps its own. `zoom` is used rather than a
// transform so fixed elements (the menu button, overlays) keep positioning correctly. At the
// default size the value is 1, a no-op. --app-zoom lets viewport-sized pieces (the check-in
// sheet, the menu) divide the zoom back out, so they still fit the screen at larger sizes.
export function AppTextScale({ children }: { children: ReactNode }) {
  const { readerScale } = useSettings();
  const style = {
    zoom: readerScale,
    "--app-zoom": readerScale,
  } as CSSProperties;
  return <div style={style}>{children}</div>;
}
