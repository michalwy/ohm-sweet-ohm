import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { prisma, userDb } from "@/server/db/prisma";
import { hasPendingInvitationForEmail } from "@/server/members/workspaceInvitations";

import { decideAdmission, type AdmissionDecision } from "./admissionPolicy";
import { EXTERNAL_PROVIDER_ID, externalAccountKey } from "./identitySource";
import { hasPresentedWorkspaceGrant } from "./workspaceGrant";

/**
 * The admission rule of external mode (ADR 0045 § 4) with its live inputs. It runs at every
 * arrival, the first and every later one, before a row is created and before a session is made,
 * and a refusal writes nothing.
 */

/** A person arriving from the provider, as the verified ID token (or access token) reports them. */
export type Arrival = {
  issuer: string;
  subject: string;
  /** The reported email, lower-cased; null when the provider reported none. */
  email: string | null;
  emailVerified: boolean;
  /** The headers of the request the person arrived with, when there is one (a grant cookie, #553). */
  requestHeaders: Headers | null;
};

/**
 * The two grounds other issues build (ADR 0045 § *Who builds what*): #553 the workspace creation
 * grant, presented in its cookie with the arrival; #58 a pending workspace invitation for the
 * verified email reported at this arrival.
 */
export type AdmissionGrounds = {
  /** A pending workspace invitation for the arrival's verified email (#58). */
  hasPendingInvitation(arrival: Arrival): Promise<boolean>;
  /** A valid workspace creation grant for this person, presented with this arrival (#553). */
  hasValidGrant(arrival: Arrival): Promise<boolean>;
};

export const defaultAdmissionGrounds: AdmissionGrounds = {
  // Asked only once the arrival's email is known to be verified (`checkAdmission`).
  hasPendingInvitation: async (arrival) => (arrival.email ? hasPendingInvitationForEmail(arrival.email) : false),
  hasValidGrant: hasPresentedWorkspaceGrant
};

/** Decides whether `arrival` is let in. Reads only. */
export async function checkAdmission(
  arrival: Arrival,
  grounds: AdmissionGrounds = defaultAdmissionGrounds
): Promise<AdmissionDecision> {
  if (!arrival.emailVerified || !arrival.email) {
    return decideAdmission({ emailVerified: false, row: null, hasPendingInvitation: false, hasValidGrant: false });
  }

  const account = await prisma.account.findUnique({
    where: {
      providerId_accountId: {
        providerId: EXTERNAL_PROVIDER_ID,
        accountId: externalAccountKey(arrival.issuer, arrival.subject)
      }
    },
    select: { user: { select: { id: true, deletedAt: true } } }
  });
  // A person's memberships are read as that person (#554).
  const row = account
    ? {
        deleted: account.user.deletedAt !== null,
        membershipCount: await userDb(account.user.id).workspaceMember.count({
          where: { userId: account.user.id }
        })
      }
    : null;

  // The grounds that need a lookup are asked only when the cheaper ones have not decided.
  const settled = decideAdmission({ emailVerified: true, row, hasPendingInvitation: false, hasValidGrant: false });

  if (settled.admitted || row?.deleted) {
    return settled;
  }

  return decideAdmission({
    emailVerified: true,
    row,
    hasPendingInvitation: await grounds.hasPendingInvitation(arrival),
    hasValidGrant: await grounds.hasValidGrant(arrival)
  });
}

/**
 * Frees an address held by a stale row (ADR 0045 § 3). `User.email` stays unique, and the provider
 * reports an address for one person at a time, so another person's row that still holds the
 * arriving person's verified address is out of date by definition: its email becomes a placeholder
 * that cannot be an address and its verified flag is cleared, until its own person arrives again.
 *
 * Only a row that signs in through the provider is touched. A row of local mode (no provider
 * account) is left as it is, so that setting the source back to local restores it (§ 11); the
 * arriving person is then refused by the sign-in library, as the row cannot be joined by email.
 */
export async function releaseStaleEmail(arrival: Arrival): Promise<void> {
  if (!arrival.email || !arrival.emailVerified) {
    return;
  }

  const ownKey = externalAccountKey(arrival.issuer, arrival.subject);
  const holder = await prisma.user.findUnique({
    where: { email: arrival.email },
    select: { id: true, accounts: { select: { providerId: true, accountId: true } } }
  });

  if (!holder) {
    return;
  }

  const isOwnRow = holder.accounts.some(
    (account) => account.providerId === EXTERNAL_PROVIDER_ID && account.accountId === ownKey
  );
  const signsInThroughProvider = holder.accounts.some((account) => account.providerId === EXTERNAL_PROVIDER_ID);

  if (isOwnRow || !signsInThroughProvider) {
    return;
  }

  await prisma.user.updateMany({
    where: { id: holder.id, email: arrival.email },
    data: { email: stalePlaceholderEmail(holder.id), emailVerified: false }
  });
}

/** A placeholder no person can hold (`.invalid` is reserved, RFC 2606). */
export function stalePlaceholderEmail(userId: string) {
  return `${userId}@stale.invalid`;
}

const arrivalRequest = new AsyncLocalStorage<Headers>();

/**
 * Runs the sign-in library's handler with the request's headers at hand, so the admission rule can
 * read what the arrival presents (a grant cookie, #553) without the library passing it down.
 */
export function withArrivalRequest<T>(request: Request, run: () => Promise<T>): Promise<T> {
  return arrivalRequest.run(request.headers, run);
}

/** The headers of the request being handled, or null outside one. */
export function currentArrivalHeaders(): Headers | null {
  return arrivalRequest.getStore() ?? null;
}
