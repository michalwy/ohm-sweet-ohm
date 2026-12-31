import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PARCEL_CARRIERS, parcelCarrierName, parcelLink, readParcel, takesParcels, toParcelCarrier } from "@/lib/parcels";

describe("the parcels of an order (#851)", () => {
  test("every carrier has a name, and all but Other a page of its own that takes the number, encoded", () => {
    for (const carrier of PARCEL_CARRIERS) {
      assert.ok(parcelCarrierName(carrier));
      const link = parcelLink({ carrier, trackingNumber: "A&b=1/#?", trackingUrl: null });
      if (carrier === "OTHER") {
        assert.equal(link, null);
        continue;
      }
      const url = new URL(link ?? "");
      assert.equal(url.protocol, "https:", carrier);
      assert.equal(url.hash, "", carrier);
      assert.ok([...url.searchParams.values()].includes("A&b=1/#?"), carrier);
      assert.equal(parcelLink({ carrier, trackingNumber: null, trackingUrl: null }), null);
    }
  });

  test("a carrier that this release does not know is another one", () => {
    assert.equal(toParcelCarrier("GLS"), "GLS");
    for (const unknown of ["PIGEON", "toString", "__proto__"]) assert.equal(toParcelCarrier(unknown), "OTHER", unknown);
  });

  test("a number loses the spaces of its label, and a link sent for a listed carrier is not kept", () => {
    assert.deepEqual(readParcel({ carrier: "DPD", trackingNumber: " 1300 0123\t45 ", trackingUrl: "javascript:alert(1)" }), {
      ok: true,
      parcel: { carrier: "DPD", trackingNumber: "1300012345", trackingUrl: null }
    });
  });

  test("Other takes a link of the web, and the number is optional", () => {
    assert.deepEqual(readParcel({ carrier: "OTHER", trackingUrl: " https://track.example/a?b=1 " }), {
      ok: true,
      parcel: { carrier: "OTHER", trackingNumber: null, trackingUrl: "https://track.example/a?b=1" }
    });
    for (const trackingUrl of [
      undefined, null, "", "track.example/1", "//track.example", "javascript:alert(1)", " JavaScript:alert(1)",
      "java\nscript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://track.example", `https://track.example/${"a".repeat(2000)}`
    ]) {
      assert.deepEqual(
        readParcel({ carrier: "OTHER", trackingNumber: "1", trackingUrl }),
        { ok: false, field: "trackingUrl", code: "invalid-tracking-url" },
        String(trackingUrl)
      );
    }
  });

  test("what else is refused, at its field", () => {
    assert.deepEqual(readParcel({ carrier: "PIGEON", trackingNumber: "1" }), { ok: false, field: "carrier", code: "invalid-parcel-carrier" });
    assert.deepEqual(readParcel({ carrier: "GLS", trackingNumber: "  " }), { ok: false, field: "trackingNumber", code: "missing-tracking-number" });
    assert.deepEqual(readParcel({ carrier: "GLS", trackingNumber: "1".repeat(101) }), {
      ok: false,
      field: "trackingNumber",
      code: "invalid-tracking-number"
    });
  });

  test("an order takes them once it is placed, until it is cancelled", () => {
    assert.deepEqual(["DRAFT", "ORDERED", "RECEIVED", "CLOSED", "CANCELLED"].filter(takesParcels), ["ORDERED", "RECEIVED", "CLOSED"]);
  });
});
