import Link from "next/link";

import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import { linkButtonClass } from "@/app/feedback/feedback-entry-classes";
import { NavIcon } from "@/app/nav-icons";
import { SidebarIconItem } from "@/app/sidebar";
import {
  sidebarCountClass,
  sidebarCountText,
  sidebarIconButtonClass,
  sidebarIconCountClass
} from "@/app/sidebar-classes";

export type MyFeedbackLinkVariant = "sidebar" | "link";

const linkCountClass = `${sidebarCountClass} ml-1.5 h-5 min-w-5 text-xs`;

/** The link and its number (#654); `MyFeedbackLink` counts. */
export function MyFeedbackLinkView({ variant, waiting }: { variant: MyFeedbackLinkVariant; waiting: number }) {
  const count =
    waiting > 0 ? (
      <>
        <span aria-hidden="true" className={variant === "sidebar" ? sidebarIconCountClass : linkCountClass}>
          {sidebarCountText(waiting)}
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
