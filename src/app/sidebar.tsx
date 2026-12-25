"use client";

import { useId, useRef, useState, useSyncExternalStore, type FocusEvent, type ReactNode } from "react";

import { Tooltip } from "@/app/floating";
import { NavIcon } from "@/app/nav-icons";
import { sidebarButtonClass, sidebarIconButtonClass, sidebarLabelClass } from "@/app/sidebar-classes";
import {
  SIDEBAR_COLLAPSED_CLASS,
  SIDEBAR_COLLAPSED_VALUE,
  SIDEBAR_STORAGE_KEY
} from "@/app/sidebar-collapse";

/**
 * The interactive parts of the workspace sidebar (#76). Whether it is collapsed is a class on <html>
 * (`sidebar-collapse.ts`): the styles need nothing from here, only the tooltips and the toggle do.
 */

const copy = {
  collapse: "Collapse sidebar",
  expand: "Expand sidebar",
  accountMenu: "Your account"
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

/** An item that is its icon alone in the expanded sidebar too (#679), so its tooltip always works. */
export function SidebarIconItem({ label, children }: { label: string; children: ReactNode }) {
  const collapsed = useSidebarCollapsed();

  return (
    <Tooltip label={label} side={collapsed ? "right" : "top"}>
      {children}
    </Tooltip>
  );
}

/** At the top of the sidebar, beside the app's name; under its logo while collapsed. */
export function SidebarCollapseButton() {
  const collapsed = useSidebarCollapsed();
  const label = collapsed ? copy.expand : copy.collapse;

  return (
    <Tooltip className="ml-auto inline-flex sidebar-collapsed:ml-0" label={label} side="right">
      <button className={sidebarIconButtonClass} type="button" onClick={() => setCollapsed(!collapsed)}>
        <NavIcon className="sidebar-collapsed:rotate-180" name="chevron-double-left" />
        <span className="sr-only">{label}</span>
      </button>
    </Tooltip>
  );
}

/**
 * What belongs to the person (#679), behind the row with their email: `children` are the menu's items.
 * The browser's own popover opens it, closes it on Escape or a click elsewhere, and gives the focus
 * back. It is a list of ordinary controls reached with Tab, not an ARIA `menu`. The row is the last
 * thing in a frame as high as the window, so the menu's place needs no measuring.
 */
export function SidebarAccountMenu({ userEmail, children }: { userEmail: string; children: ReactNode }) {
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  /** Tab out of the menu closes it, so it does not stay over the links the focus went to. */
  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;

    if (next && next !== buttonRef.current && !event.currentTarget.contains(next)) {
      event.currentTarget.hidePopover();
    }
  }

  return (
    <>
      {/* The email is cut when it is long, so the tooltip has it in the expanded sidebar too. */}
      <Tooltip className="block" disabled={open} label={userEmail} side="right">
        <button ref={buttonRef} className={sidebarButtonClass} popoverTarget={menuId} type="button">
          <NavIcon name="user-circle" />
          <span className="sr-only">{copy.accountMenu}: </span>
          <span className={sidebarLabelClass}>{userEmail}</span>
          <NavIcon className="ml-auto sidebar-collapsed:hidden" name="chevron-up-down" />
        </button>
      </Tooltip>
      <div
        aria-label={copy.accountMenu}
        className="fixed inset-auto bottom-12 left-3 m-0 w-60 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-1 text-[var(--color-text-primary)] shadow-lg sidebar-collapsed:bottom-3 sidebar-collapsed:left-16"
        id={menuId}
        popover="auto"
        role="group"
        onBlur={handleBlur}
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        <p className="hidden truncate px-3 pt-2 text-xs leading-5 text-[var(--color-text-muted)] sidebar-collapsed:block">
          {userEmail}
        </p>
        {children}
      </div>
    </>
  );
}
