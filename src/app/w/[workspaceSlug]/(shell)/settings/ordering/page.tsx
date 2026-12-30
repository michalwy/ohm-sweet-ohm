import { notFound, redirect } from "next/navigation";

import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { actorHasPermission } from "@/server/access-control/actor";
import { OrderingDefaultsClient } from "@/app/ordering-defaults-client";
import { requestFailedText } from "@/app/request-failed-copy";

export const dynamic = "force-dynamic";

const copy = {
  currency: "Currency",
  currencyHelp:
    "The workspace's primary currency. New purchase orders start with it when the supplier has no currency of its own.",
  priceEntryMode: "Default price entry mode",
  net: "Net",
  gross: "Gross",
  defaultTaxRate: "Default tax rate (%)",
  defaultTaxRatePlaceholder: "0",
  defaultTaxRateHelp:
    "Applied to new purchase orders when no supplier default is set.",
  saveChanges: "Save changes",
  saved: "Saved",
  noPermission: "Only workspace admins can update ordering defaults.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  invalidTaxRate: "Enter a valid tax rate between 0 and 99.99."
};

type OrderingPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function OrderingPage({ params }: OrderingPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canManage = actorHasPermission(context, "admin");

  return (
    <OrderingDefaultsClient
      canManage={canManage}
      copy={copy}
      currency={context.workspace.primaryCurrency}
      initialPriceEntryMode={
        (context.workspace.defaultPriceEntryMode as "net" | "gross") ?? "net"
      }
      initialTaxRate={context.workspace.defaultTaxRate?.toString() ?? ""}
      workspaceSlug={workspaceSlug}
    />
  );
}
