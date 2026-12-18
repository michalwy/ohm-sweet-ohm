/**
 * The admission rule of external mode (ADR 0045 § 4), as a pure decision: no Prisma or server
 * infrastructure here, so it is unit-testable. `admission.ts` gathers the inputs.
 *
 * A person is let in only with one of three grounds: a membership in this installation, a pending
 * workspace invitation for the verified email the provider reports now, or a valid workspace
 * creation grant presented with this arrival. An email the provider does not report as verified is
 * refused before the grounds are looked at, and a row with the deletion mark is refused whatever
 * its grounds.
 */

export type AdmissionGround = "membership" | "invitation" | "grant";

/** Why a person was refused; each has its own page (`/sign-in/refused`). */
export type AdmissionRefusal = "email-not-verified" | "no-access";

export type AdmissionDecision =
  | { admitted: true; ground: AdmissionGround }
  | { admitted: false; reason: AdmissionRefusal };

export type AdmissionInput = {
  /** What the provider reports at this arrival. */
  emailVerified: boolean;
  /** The person's account row, found by issuer and subject; null when there is none yet. */
  row: { deleted: boolean; membershipCount: number } | null;
  /** A pending workspace invitation for the reported email (#58). */
  hasPendingInvitation: boolean;
  /** A valid workspace creation grant for this person, presented with this arrival (#553). */
  hasValidGrant: boolean;
};

export function decideAdmission(input: AdmissionInput): AdmissionDecision {
  if (!input.emailVerified) {
    return { admitted: false, reason: "email-not-verified" };
  }

  if (input.row?.deleted) {
    return { admitted: false, reason: "no-access" };
  }

  if (input.row && input.row.membershipCount > 0) {
    return { admitted: true, ground: "membership" };
  }

  if (input.hasPendingInvitation) {
    return { admitted: true, ground: "invitation" };
  }

  if (input.hasValidGrant) {
    return { admitted: true, ground: "grant" };
  }

  return { admitted: false, reason: "no-access" };
}

/** The error code the sign-in library carries to the refusal page for each refusal. */
export const ADMISSION_ERROR_CODES: Record<AdmissionRefusal, string> = {
  "email-not-verified": "oso_email_not_verified",
  "no-access": "oso_no_access"
};

/** Which refusal page an error code from the sign-in callback shows; anything else is a failure. */
export function refusalPageFor(errorCode: string | undefined): AdmissionRefusal | "failed" {
  if (errorCode === ADMISSION_ERROR_CODES["email-not-verified"]) {
    return "email-not-verified";
  }

  if (errorCode === ADMISSION_ERROR_CODES["no-access"]) {
    return "no-access";
  }

  return "failed";
}
