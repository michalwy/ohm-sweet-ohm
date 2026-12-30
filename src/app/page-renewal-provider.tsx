"use client";

import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider
} from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import { forgetCopiesAfterSave } from "@/app/list-copies";
import {
  callFailure,
  createPageRenewal,
  repeatDelay,
  shouldRepeatRead,
  type PageNotice,
  type PageRenewal
} from "@/app/page-renewal";
import { pageRenewalCopy as copy } from "@/app/page-renewal-copy";

const LAST_RELOAD_KEY = "oso:page-renewed-at";
const LAST_SESSION_RENEWAL_KEY = "oso:session-renewed-at";

function storedTime(storage: Storage, key: string) {
  const value = Number(storage.getItem(key));
  return value > 0 ? value : null;
}

export function createClientWithRenewal(notify: (notice: PageNotice) => void, refresh: () => void) {
  // Fields somebody typed in or chose from, while they are on the page. A field whose value survives a
  // reload by itself (a filter, kept in the address) is under `data-reload-safe` and does not count.
  // What is shown only once, such as a link, is under `data-shown-once` and counts while it is there.
  const editedFields = new Set<Element>();

  function forgetRemovedFields() {
    for (const field of editedFields) {
      if (!field.isConnected) editedFields.delete(field);
    }
  }

  const renewal = createPageRenewal({
    // In development the build changes with every restart of the server.
    pageBuild: process.env.NODE_ENV === "production" ? (process.env.OSO_BUILD_ID ?? "") : "",
    serverBuild: async () => {
      const response = await fetch("/api/version", { cache: "no-store" });
      return response.ok ? ((await response.json()) as { build: string }).build : "";
    },
    now: () => Date.now(),
    hasWork: (except) => {
      forgetRemovedFields();
      return (
        [...editedFields].some((field) => !except?.contains(field)) ||
        document.querySelector("dialog[open], [data-shown-once]") !== null ||
        queryClient.isMutating() > 0
      );
    },
    lastReload: () => storedTime(window.sessionStorage, LAST_RELOAD_KEY),
    reload: () => {
      window.sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
      window.location.reload();
    },
    refresh,
    notify,
    lastSessionRenewal: () => storedTime(window.localStorage, LAST_SESSION_RENEWAL_KEY),
    renewSession: () => {
      window.localStorage.setItem(LAST_SESSION_RENEWAL_KEY, String(Date.now()));
      // The library's own address, not a server action. Without an answer the next page asks again.
      fetch("/api/auth/get-session", { cache: "no-store" }).catch(() => {
        window.localStorage.removeItem(LAST_SESSION_RENEWAL_KEY);
      });
    }
  });

  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        if (callFailure(error) === "page-too-old") void renewal.readRefused();
      }
    }),
    mutationCache: new MutationCache({
      // Before the save's own code, which has what its page shows read again. Without an answer, or refused
      // half-way, it may have changed something all the same.
      onError: (error, _variables, _onMutateResult, mutation) => {
        forgetCopiesAfterSave(queryClient);
        renewal.saveFailed(error, mutation.options.onError !== undefined);
      },
      onSuccess: () => {
        forgetCopiesAfterSave(queryClient);
        // After the save's own code, which closes its dialog, and once it no longer counts as on its way.
        window.setTimeout(() => void renewal.saved());
      }
    }),
    defaultOptions: {
      queries: { staleTime: 30_000, retry: shouldRepeatRead, retryDelay: repeatDelay }
    }
  });

  function watch() {
    renewal.opened();

    const left = () => renewal.left();
    const returned = () => void renewal.returned();
    const used = () => renewal.used();
    const visibilityChanged = () => (document.hidden ? left() : returned());
    const edited = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest("[data-reload-safe]")) {
        forgetRemovedFields();
        editedFields.add(event.target);
      }
    };

    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("blur", left);
    window.addEventListener("focus", returned);
    document.addEventListener("input", edited, true);
    document.addEventListener("change", edited, true);
    document.addEventListener("keydown", used, true);
    document.addEventListener("pointerdown", used, true);

    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", returned);
      document.removeEventListener("input", edited, true);
      document.removeEventListener("change", edited, true);
      document.removeEventListener("keydown", used, true);
      document.removeEventListener("pointerdown", used, true);
    };
  }

  return { queryClient, renewal, watch };
}

const PageRenewalContext = createContext<PageRenewal | null>(null);

/** For a call made outside a query or a mutation, and for the page that shows a broken one. */
export function usePageRenewal() {
  const renewal = useContext(PageRenewalContext);

  if (!renewal) {
    throw new Error("usePageRenewal needs the PageRenewalProvider above it");
  }

  return renewal;
}

export function PageRenewalProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const [{ queryClient, renewal, watch }] = useState(() => createClientWithRenewal(setNotice, router.refresh));

  useEffect(() => watch(), [watch]);

  return (
    <PageRenewalContext.Provider value={renewal}>
      <QueryClientProvider client={queryClient}>
        {children}
        {notice ? <PageNoticeBox key={notice} notice={notice} onDismiss={() => setNotice(null)} /> : null}
      </QueryClientProvider>
    </PageRenewalContext.Provider>
  );
}

/**
 * Stays until it is dismissed. It opens in the browser's top layer, inside the dialog on top when
 * there is one: outside it, it could be seen but not clicked.
 */
function PageNoticeBox({ notice, onDismiss }: { notice: PageNotice; onDismiss: () => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [container] = useState<Element>(
    () => [...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body
  );

  useEffect(() => {
    boxRef.current?.showPopover?.();
  }, []);

  const { title, body } = copy.notices[notice];

  return createPortal(
    <div
      ref={boxRef}
      className="fixed inset-auto right-6 top-6 m-0 w-96 rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] p-4 text-sm text-[var(--color-text-primary)] shadow-lg"
      popover="manual"
      role="alert"
    >
      <p className="font-semibold">{title}</p>
      <p className="mt-1 leading-6 text-[var(--color-text-secondary)]">{body}</p>
      <div className="mt-3 flex justify-end gap-2">
        <button className={noticeButtonClassName} type="button" onClick={onDismiss}>
          {copy.dismiss}
        </button>
        {notice === "page-too-old" || notice === "saved-on-old-page" ? (
          <button className={noticeButtonClassName} type="button" onClick={() => window.location.reload()}>
            {copy.reload}
          </button>
        ) : null}
      </div>
    </div>,
    container
  );
}

export const noticeButtonClassName =
  "min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";
