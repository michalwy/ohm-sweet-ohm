import type { PageNotice } from "@/app/page-renewal";

export const pageRenewalCopy = {
  notices: {
    "page-too-old": {
      title: "OhmSweetOhm was updated",
      body: "This page is from another version and cannot do that. Copy what you have typed, then reload the page."
    },
    "no-answer": {
      title: "No answer from OhmSweetOhm",
      body: "Your last change may not have been saved. Look whether it is there, then try again."
    },
    "save-refused": {
      title: "That was not done",
      body: "OhmSweetOhm could not do it as it was sent. Check what you entered, then try again."
    }
  } satisfies Record<PageNotice, { title: string; body: string }>,
  reload: "Reload page",
  dismiss: "Dismiss",
  brokenTitle: "This page could not be shown",
  brokenBody: "Something went wrong here. Reload the page to try again."
};
