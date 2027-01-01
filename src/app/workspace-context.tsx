"use client";

import { createContext, useContext } from "react";
import type { ReactNode } from "react";

const WorkspaceContext = createContext<string | null>(null);
const PersonContext = createContext("");

export function WorkspaceProvider({
  workspaceSlug,
  personId = "",
  children
}: {
  workspaceSlug: string;
  /** Who is signed in. */
  personId?: string;
  children: ReactNode;
}) {
  return (
    <WorkspaceContext.Provider value={workspaceSlug}>
      <PersonContext.Provider value={personId}>{children}</PersonContext.Provider>
    </WorkspaceContext.Provider>
  );
}

export function useWorkspaceSlug(): string {
  const slug = useContext(WorkspaceContext);
  if (!slug) throw new Error("useWorkspaceSlug must be used within a WorkspaceProvider");
  return slug;
}

/** The id of the person who is signed in, to keep apart what one browser remembers for several people. */
export function usePersonId(): string {
  return useContext(PersonContext);
}
