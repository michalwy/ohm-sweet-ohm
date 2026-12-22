/** The copy of Settings → Members (#58), shared by the page and its client component. */
export const membersCopy = {
  noPermission: "You do not have permission to see this workspace's members.",
  readOnly: "You can see the members, but not change them.",
  inviteTitle: "Invite someone",
  inviteLocal:
    "OSO sends no email: you get a link to pass on yourself. It works once, for whoever opens it first, and expires after 7 days.",
  inviteExternal:
    "OSO sends no email: tell the person yourself. They get in when they sign in through your sign-in provider with this address, verified there. The invitation expires after 7 days.",
  email: "Email",
  emailPlaceholder: "name@example.com",
  roles: "Roles",
  administers: "administers",
  invite: "Invite",
  inviting: "Inviting…",
  invited: (email: string) => `${email} is invited.`,
  linkLabel: "Invitation link, shown only now",
  copyLink: "Copy link",
  copied: "Copied",
  membersTitle: "Members",
  nameColumn: "Member",
  rolesColumn: "Roles",
  sinceColumn: "Member since",
  you: "you",
  saveRoles: "Save roles",
  remove: "Remove",
  removeTitle: "Remove",
  removeBody:
    "They lose access to this workspace at their next request. What they created stays. You can invite them again later.",
  invitationsTitle: "Pending invitations",
  noInvitations: "No pending invitations.",
  invitedByColumn: "Invited by",
  expiresColumn: "Expires",
  cancelInvitation: "Cancel invitation",
  cancelTitle: "Cancel the invitation for",
  cancelBody: "Its link stops working at once. You can invite the same address again afterwards.",
  keep: "Keep",
  close: "Close",
  errors: {
    "invalid-email": "Enter an email address.",
    "invalid-input": "Check the email address and choose at least one role.",
    "member-requires-role": "Choose at least one role.",
    "role-not-in-workspace": "A chosen role no longer exists. Reload the page.",
    "already-member": "This address already belongs to a member of the workspace.",
    "invitation-already-pending":
      "This address already has a pending invitation. Cancel it first to make a new one.",
    "invitation-not-found": "This invitation is no longer pending.",
    "member-not-found": "This person is no longer a member.",
    "last-administrator": "The workspace needs at least one administrator: this would leave none.",
    "workspace-requires-admin": "Only an administrator of the workspace can give or take administration.",
    "workspace-permission-denied": "You do not have permission to manage members."
  } as Record<string, string>,
  failed: "That did not work. Try again."
};
