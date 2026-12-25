"use client";

import { useSyncExternalStore } from "react";

import { useTheme, type Theme } from "@/app/theme-provider";

const themeLabels: Record<string, string> = {
  auto: "Auto",
  light: "Light",
  dark: "Dark",
};

const subscribeToNothing = () => () => undefined;

export function ThemeToggle() {
  const { theme, setTheme, themes } = useTheme();
  // The server does not know the saved theme, so the first render shows what it sent.
  const shown = useSyncExternalStore<Theme>(subscribeToNothing, () => theme, () => "auto");

  return (
    <div className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm text-[var(--color-text-muted)]">
      <span className="shrink-0">Theme</span>
      <div className="flex gap-1">
        {themes.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTheme(t)}
            aria-pressed={shown === t}
            className={
              shown === t
                ? "rounded px-2 py-0.5 font-medium text-[var(--color-accent)]"
                : "rounded px-2 py-0.5 text-[var(--color-text-placeholder)] hover:text-[var(--color-text-secondary)]"
            }
          >
            {themeLabels[t] ?? t}
          </button>
        ))}
      </div>
    </div>
  );
}
