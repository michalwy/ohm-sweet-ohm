import "server-only";

import type { User } from "@/generated/prisma/client";
import { getCurrentSession } from "@/server/auth/currentContext";

import { isInstanceAdmin } from "./instanceAdmin";

/** The signed-in user when they are an instance administrator; null otherwise (or signed out). */
export async function getSessionInstanceAdmin(): Promise<Pick<User, "id" | "email" | "name"> | null> {
  const session = await getCurrentSession();

  if (!session || !(await isInstanceAdmin(session.user.id))) {
    return null;
  }

  return { id: session.user.id, email: session.user.email, name: session.user.name };
}
