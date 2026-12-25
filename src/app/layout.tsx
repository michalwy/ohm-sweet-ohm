import type { Metadata } from "next";
import { PageRenewalProvider } from "@/app/page-renewal-provider";
import { SIDEBAR_COLLAPSE_SCRIPT } from "@/app/sidebar-collapse";
import { ThemeProvider } from "@/app/theme-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "OhmSweetOhm",
  description: "Home electronics workshop management."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Applies the saved theme class before first paint to avoid flash */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){var t=localStorage.getItem('oso:theme')||'auto';if(t==='auto'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.classList.add('theme-'+t);})();`
          }}
        />
        {/* The same for a sidebar the person collapsed */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_COLLAPSE_SCRIPT }} />
      </head>
      <body>
        <PageRenewalProvider>
          <ThemeProvider>{children}</ThemeProvider>
        </PageRenewalProvider>
      </body>
    </html>
  );
}
