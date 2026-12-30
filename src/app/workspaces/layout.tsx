import type { ReactNode } from "react";

import { BrowserErrorsReporter } from "@/app/browser-errors-reporter";

export default function WorkspacesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <BrowserErrorsReporter />
      {children}
    </>
  );
}
