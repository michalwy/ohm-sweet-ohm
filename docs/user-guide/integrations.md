---
title: Integrations
---

## Configure Supplier Integrations

In **Settings > Integrations**, you can configure workspace-level supplier settings.

Current providers:

- DigiKey (client ID + client secret)
- TME (API token + application secret)

You can also choose which provider is active for the workspace.

The credentials are never shown again in full: the page shows the first of the two and says whether the
secret is saved. Whether they are stored encrypted is up to whoever runs the installation
([Encrypting supplier credentials](deployment.md#encrypting-supplier-credentials)). If the page says that
the saved credentials can no longer be read, the installation has lost or replaced its secret: enter them
again.

Assistants and scripts can search the active provider too, through the
[API and MCP server](api-and-mcp.md#what-is-available): they use the workspace's credentials and
send the supplier exactly what the add-part dialog sends, but can never read or change the
credentials. A search needs the **parts:write** permission, as adding a part does, and looking up a
part's supplier number for a purchase order needs **purchase-orders:write**. They can also
ask whether each provider is set up and which one is active (`get_supplier_integrations`): the
answer is a yes or no per provider, never any part of a credential.

DigiKey's search answers carry prices, and OSO saves them to the parts' supplier price lists
([Supplier Prices](parts.md#supplier-prices)). They also say whether a part is still made, and OSO fills
in the [lifecycle status](parts.md#lifecycle-status) of parts that have none. Beyond the searches you make, OSO asks DigiKey for a
part's prices only when the part is opened or its prices are refreshed, never for many parts at
once. Opening a part does not ask again within 24 hours of the last ask for it, **Refresh prices** not
within a minute. TME's search answers carry no prices, so OSO
asks TME for prices on the same occasions and under the same limits: when a part is opened or
refreshed, it asks for the prices of the TME symbol the part was last
priced by, or else searches TME for the part's catalog number and asks for the prices of the TME
product that is the part, by TME's symbol or by the manufacturer's part number
([Supplier Prices](parts.md#supplier-prices)). Whether TME shows net or gross prices depends on the TME
account whose credentials you entered; OSO saves net prices either way.
