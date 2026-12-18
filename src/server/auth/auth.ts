import "server-only";

import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";

import { getAuthSecret } from "@/server/auth/authSecret";
import { canCreateAccount } from "@/server/auth/registration";
import { hasClaimedInvitation } from "@/server/auth/signUpInvitations";
import { prisma } from "@/server/db/prisma";

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  secret: getAuthSecret(),
  database: prismaAdapter(prisma, {
    provider: "postgresql"
  }),
  user: {
    modelName: "User"
  },
  session: {
    modelName: "Session"
  },
  account: {
    modelName: "Account"
  },
  verification: {
    modelName: "Verification"
  },
  emailAndPassword: {
    enabled: true
  },
  // Better Auth's own limits (on in production) are counted in the database, so every copy of the
  // app counts the same requests (#550, ADR 0046); its default is the process's memory.
  rateLimit: {
    storage: "database",
    modelName: "RateLimit"
  },
  databaseHooks: {
    user: {
      create: {
        // Registration is closed by default (#323); this guards the sign-up API as well as the page.
        // A sign-up the page runs for a claimed invitation (#439) is let through.
        before: async () => {
          if (!hasClaimedInvitation() && !(await canCreateAccount())) {
            throw new APIError("FORBIDDEN", { message: "Registration is closed." });
          }
        }
      }
    },
    session: {
      create: {
        // A deleted account (#513) gets no session, whatever way of signing in asked for one. The
        // sign-in page answers this as it answers a wrong password.
        before: async (session) => {
          const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { deletedAt: true } });

          if (user?.deletedAt) {
            throw new APIError("FORBIDDEN", { message: "This account is deleted." });
          }
        }
      }
    }
  },
  plugins: [nextCookies()]
});
