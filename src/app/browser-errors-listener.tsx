"use client";

import { useState } from "react";

import { browserErrors } from "@/app/browser-errors";

/**
 * Turns the reporting on as it is drawn, not in an effect: a page that breaks the first time it is drawn
 * takes its layout with it, before any effect has run.
 */
export function BrowserErrorsListener() {
  useState(() => {
    if (typeof window !== "undefined") browserErrors.turnOn();
  });

  return null;
}
