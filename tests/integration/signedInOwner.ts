import { auth } from "../../src/server/auth/auth";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/** Another owner of the workspace, signed in: the cookie to call the app's actions with (`runInRequest`). */
export async function signInAsOwner(workspaceId: string): Promise<string> {
  const password = "signed-in-owner-password";
  const email = `signed-in-${uniqueSuffix()}@example.test`;
  const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  try {
    const { user } = await auth.api.signUpEmail({ body: { name: "Signed In", email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const role = await prisma.role.findFirstOrThrow({ where: { workspaceId, name: "owner" } });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: user.id, roles: { create: [{ roleId: role.id }] } }
    });
    return (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
  } finally {
    if (previous === undefined) delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
    else process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
  }
}
