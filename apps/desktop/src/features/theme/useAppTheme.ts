import { useEffect, useState } from "react";
import { APP_EVENTS } from "../../shared/events/appEvents";
import { applyThemeTokens, readStoredTheme } from "./themeTokens";

export function useAppTheme() {
  const [theme, setTheme] = useState(readStoredTheme);
  useEffect(() => { applyThemeTokens(theme); }, [theme]);
  useEffect(() => {
    const refresh = () => setTheme(readStoredTheme());
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    window.addEventListener(APP_EVENTS.settingsChanged, refresh);
    window.addEventListener("storage", refresh);
    media.addEventListener("change", refresh);
    refresh();
    return () => {
      window.removeEventListener(APP_EVENTS.settingsChanged, refresh);
      window.removeEventListener("storage", refresh);
      media.removeEventListener("change", refresh);
    };
  }, []);
  return theme;
}
