"use client";

import { useSyncExternalStore, type ReactNode } from "react";

import { Tooltip } from "@/app/floating";
import { NavIcon, type NavIconName } from "@/app/nav-icons";
import { sidebarButtonClass, sidebarLabelClass } from "@/app/sidebar-classes";
import {
  SIDEBAR_COLLAPSED_CLASS,
  SIDEBAR_COLLAPSED_VALUE,
  SIDEBAR_STORAGE_KEY
} from "@/app/sidebar-collapse";
import { useTheme, type Theme } from "@/app/theme-provider";

/**
 * The interactive parts of the workspace sidebar (#76). Whether it is collapsed is a class on <html>
 * (`sidebar-collapse.ts`): the styles need nothing from here, only the tooltips and the toggle do.
 */

const copy = {
  collapse: "Collapse sidebar",
  expand: "Expand sidebar",
  theme: "Theme",
  themes: { auto: "Auto", light: "Light", dark: "Dark" } satisfies Record<Theme, string>
};

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readCollapsed() {
  return document.documentElement.classList.contains(SIDEBAR_COLLAPSED_CLASS);
}

function setCollapsed(collapsed: boolean) {
  document.documentElement.classList.toggle(SIDEBAR_COLLAPSED_CLASS, collapsed);

  try {
    if (collapsed) {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, SIDEBAR_COLLAPSED_VALUE);
    } else {
      localStorage.removeItem(SIDEBAR_STORAGE_KEY);
    }
  } catch {
    // Without access to the storage the choice lasts until the page is loaded again.
  }

  listeners.forEach((listener) => listener());
}

function useSidebarCollapsed() {
  return useSyncExternalStore(subscribe, readCollapsed, () => false);
}

/** One item of the sidebar: while the sidebar is collapsed, a tooltip beside the icon says its name. */
export function SidebarItem({ label, children }: { label: string; children: ReactNode }) {
  const collapsed = useSidebarCollapsed();

  return (
    <Tooltip className="block" disabled={!collapsed} label={label} side="right">
      {children}
    </Tooltip>
  );
}

export function SidebarCollapseButton() {
  const collapsed = useSidebarCollapsed();
  const label = collapsed ? copy.expand : copy.collapse;

  return (
    <SidebarItem label={label}>
      <button className={sidebarButtonClass} type="button" onClick={() => setCollapsed(!collapsed)}>
        <NavIcon className="sidebar-collapsed:rotate-180" name="chevron-double-left" />
        <span className={sidebarLabelClass}>{label}</span>
      </button>
    </SidebarItem>
  );
}

const themeIcons: Record<Theme, NavIconName> = { auto: "computer", light: "sun", dark: "moon" };

const subscribeToNothing = () => () => undefined;

/** The theme switch of the collapsed sidebar: one icon that goes to the next theme with each click. */
export function SidebarThemeButton() {
  const { theme, setTheme, themes } = useTheme();
  // The server does not know the saved theme, so the first render shows what it sent.
  const shown = useSyncExternalStore<Theme>(subscribeToNothing, () => theme, () => "auto");
  const label = `${copy.theme}: ${copy.themes[shown]}`;

  return (
    <div className="hidden sidebar-collapsed:block">
      <SidebarItem label={label}>
        <button
          className={sidebarButtonClass}
          type="button"
          onClick={() => setTheme(themes[(themes.indexOf(theme) + 1) % themes.length])}
        >
          <NavIcon name={themeIcons[shown]} />
          <span className={sidebarLabelClass}>{label}</span>
        </button>
      </SidebarItem>
    </div>
  );
}
