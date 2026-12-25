import Link from "next/link";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass } from "@/app/feedback/feedback-entry-classes";
import { NavIcon } from "@/app/nav-icons";
import { SidebarIconItem } from "@/app/sidebar";
import { sidebarIconButtonClass } from "@/app/sidebar-classes";

export type MyFeedbackLinkVariant = "sidebar" | "link";

const countClass =
  "inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-1 font-semibold tabular-nums text-[var(--color-warning)]";
const linkCountClass = "ml-1.5 h-5 min-w-5 text-xs";
/** In the sidebar the link is its icon alone, and the number sits on the icon's corner. */
const sidebarCountClass = "absolute right-0 top-0 h-4 min-w-4 text-[10px]";

/** The link and its number (#654); `MyFeedbackLink` counts. */
export function MyFeedbackLinkView({ variant, waiting }: { variant: MyFeedbackLinkVariant; waiting: number }) {
  const count =
    waiting > 0 ? (
      <>
        <span aria-hidden="true" className={`${countClass} ${variant === "sidebar" ? sidebarCountClass : linkCountClass}`}>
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
    <SidebarIconItem label={waiting > 0 ? `${copy.myFeedback}: ${copy.waitingOnYou(waiting)}` : copy.myFeedback}>
      <Link className={sidebarIconButtonClass} href="/feedback">
        <NavIcon name="inbox" />
        <span className="sr-only">{copy.myFeedback}</span>
        {count}
      </Link>
    </SidebarIconItem>
  );
}
