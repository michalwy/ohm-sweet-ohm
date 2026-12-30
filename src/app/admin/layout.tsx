import type { ReactNode } from "react";

import { BrowserErrorsReporter } from "@/app/browser-errors-reporter";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <BrowserErrorsReporter />
      {children}
    </>
  );
}
