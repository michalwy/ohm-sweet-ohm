"use client";

import { useEffect, useState, type ReactNode } from "react";

/** When to ask again for a picture that did not come: it may still be in preparation, or the store be away. */
const RETRY_AFTER_MS = [2_000, 5_000, 15_000];

/**
 * A picture out of the file store (#897). One that does not come leaves its place to `fallback` and is asked for
 * again a few times. Give it a `key` with its address where the same place shows one after another.
 */
export function StoredPicture({
  alt,
  className,
  fallback,
  src
}: {
  /** Empty where its name stands beside it. */
  alt: string;
  className: string;
  fallback: ReactNode;
  src: string;
}) {
  const [failures, setFailures] = useState(0);
  const [isMissing, setIsMissing] = useState(false);

  useEffect(() => {
    const delay = isMissing ? RETRY_AFTER_MS[failures - 1] : undefined;
    if (delay === undefined) return undefined;
    const timer = window.setTimeout(() => setIsMissing(false), delay);
    return () => window.clearTimeout(timer);
  }, [failures, isMissing]);

  if (isMissing) return fallback;
  return (
    // Its address asks for the session, so it cannot pass through the optimizer, and it has the right size already.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt={alt}
      className={className}
      decoding="async"
      loading="lazy"
      src={src}
      onError={() => {
        setFailures((count) => count + 1);
        setIsMissing(true);
      }}
    />
  );
}
