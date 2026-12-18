"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth, ensureExternalProvider } from "@/server/auth/auth";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { canCreateAccount } from "@/server/auth/registration";
import {
  claimSignUpInvitation,
  recordSignUpInvitationUse,
  releaseSignUpInvitation,
  runWithInvitation
} from "@/server/auth/signUpInvitations";
import { safeOAuthNextPath } from "@/server/oauth/oauthValues";
import {
  clearLastWorkspaceSlug,
  getLastWorkspaceRedirectPath
} from "@/server/workspaces/lastWorkspace";

const signInCopy = {
  emailTaken: "email-taken",
  invalid: "invalid-credentials",
  missingFields: "missing-fields",
  passwordTooShort: "password-too-short",
  registrationClosed: "registration-closed",
  invitationInvalid: "invitation-invalid"
};

export async function signInWithPassword(formData: FormData) {
  // External identity mode has no passwords (ADR 0045 § 5); refused here, not only hidden.
  if (isExternalIdentity()) {
    redirect("/sign-in");
  }

  const email = getRequiredFormValue(formData, "email");
  const password = getRequiredFormValue(formData, "password");
  // An OAuth authorization request to return to (#322); any other value is dropped.
  const next = safeOAuthNextPath(getRequiredFormValue(formData, "next"));
  const nextQuery = next ? `&next=${encodeURIComponent(next)}` : "";

  if (!email || !password) {
    redirect(`/sign-in?error=${signInCopy.missingFields}${nextQuery}`);
  }

  let userId = "";

  try {
    const signInResult = await auth.api.signInEmail({
      body: {
        email,
        password
      },
      headers: await headers()
    });

    userId = signInResult.user.id;
  } catch {
    redirect(`/sign-in?error=${signInCopy.invalid}${nextQuery}`);
  }

  if (next) {
    redirect(next);
  }

  if (!userId) {
    redirect("/workspaces");
  }

  const redirectPath = await getLastWorkspaceRedirectPath(userId);

  if (redirectPath === "/workspaces") {
    await clearLastWorkspaceSlug();
  }

  redirect(redirectPath);
}

export async function signUpWithPassword(formData: FormData) {
  // External identity mode has no registration (ADR 0045 § 5); refused here, not only hidden.
  if (isExternalIdentity()) {
    redirect("/sign-in");
  }

  // An invitation link (#439) lets one person register while registration is closed.
  const invitation = getRequiredFormValue(formData, "invitation");
  const invitationQuery = invitation ? `&invitation=${encodeURIComponent(invitation)}` : "";

  if (!invitation && !(await canCreateAccount())) {
    redirect(`/sign-up?error=${signInCopy.registrationClosed}`);
  }

  const name = getRequiredFormValue(formData, "name");
  const email = getRequiredFormValue(formData, "email");
  const password = getRequiredFormValue(formData, "password");

  if (!name || !email || !password) {
    redirect(`/sign-up?error=${signInCopy.missingFields}${invitationQuery}`);
  }

  if (password.length < 8) {
    redirect(`/sign-up?error=${signInCopy.passwordTooShort}${invitationQuery}`);
  }

  const invitationId = invitation ? await claimSignUpInvitation(invitation) : null;

  if (invitation && !invitationId) {
    redirect(`/sign-up?error=${signInCopy.invitationInvalid}${invitationQuery}`);
  }

  const signUp = async () =>
    auth.api.signUpEmail({
      body: {
        name,
        email,
        password
      },
      headers: await headers()
    });
  let created = false;

  try {
    await (invitationId ? runWithInvitation(invitationId, signUp) : signUp());
    created = true;
  } catch {
    if (invitationId) {
      await releaseSignUpInvitation(invitationId);
    }
  }

  if (!created) {
    redirect(`/sign-up?error=${signInCopy.emailTaken}${invitationQuery}`);
  }

  if (invitationId) {
    await recordSignUpInvitationUse(invitationId, email);
  }

  redirect("/workspaces");
}

export async function signOut() {
  if (isExternalIdentity()) {
    await ensureExternalProvider();

    // Ends the app's session, then signs the person out at the provider with the stored ID token
    // as the hint, coming back to `/signed-out` (ADR 0045 § 5). A provider without a sign-out
    // endpoint leaves its own session running, and the signed-out page says so.
    const result = await auth.api.signOut({
      body: { callbackURL: "/signed-out" },
      headers: await headers()
    });

    redirect(result.url ?? "/signed-out?provider-session=kept");
  }

  await auth.api.signOut({
    headers: await headers()
  });

  redirect("/sign-in");
}

function getRequiredFormValue(formData: FormData, name: string) {
  const value = formData.get(name);

  if (typeof value !== "string") {
    return "";
  }

  return value.trim();
}
