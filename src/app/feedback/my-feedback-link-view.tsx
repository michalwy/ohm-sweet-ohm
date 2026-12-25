import Link from "next/link";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass } from "@/app/feedback/feedback-entry-classes";
import { NavIcon } from "@/app/nav-icons";
import { SidebarItem } from "@/app/sidebar";
import { sidebarButtonClass, sidebarLabelClass } from "@/app/sidebar-classes";

export type MyFeedbackLinkVariant = "sidebar" | "link";

/** In the collapsed sidebar the number sits on the icon's corner, so it is seen there too. */
const countClass =
  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-1 text-xs font-semibold tabular-nums text-[var(--color-warning)]";
const sidebarCountClass =
  "ml-auto sidebar-collapsed:absolute sidebar-collapsed:right-0 sidebar-collapsed:top-0 sidebar-collapsed:ml-0";

/** The link and its number (#654); `MyFeedbackLink` counts. */
export function MyFeedbackLinkView({ variant, waiting }: { variant: MyFeedbackLinkVariant; waiting: number }) {
  const count =
    waiting > 0 ? (
      <>
        <span aria-hidden="true" className={`${countClass} ${variant === "sidebar" ? sidebarCountClass : "ml-1.5"}`}>
          {waiting > 99 ? "99+" : waiting}
        </span>
        <span className="sr-only">, {copy.waitingOnYou(waiting)}</span>
      </>
    ) : null;

  if (variant === "link") {
    return (
      <Link className={linkButtonClass} href="/feedback">
        {copy.myFeedback}
        {count}
      </Link>
    );
  }

  return (
    <SidebarItem label={waiting > 0 ? `${copy.myFeedback}: ${copy.waitingOnYou(waiting)}` : copy.myFeedback}>
      <Link className={sidebarButtonClass} href="/feedback">
        <NavIcon name="inbox" />
        <span className={sidebarLabelClass}>{copy.myFeedback}</span>
        {count}
      </Link>
    </SidebarItem>
  );
}
