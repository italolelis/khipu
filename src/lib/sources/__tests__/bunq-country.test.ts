import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bunqAdapter } from "../adapters/bunq";

/* ---------------------------------------------------------------------------
   THE COUNTRY A bunq PAYMENT WAS MADE IN, AS bunq STATES IT (#150).

   What bunq sends, from its own API reference (doc.bunq.com, the Payment object,
   and the `swagger.json` beside it): a payment's `geolocation` is FOUR NUMBERS —
   latitude, longitude, altitude, radius — and no country. The country bunq
   states is the counterparty's, `counterparty_alias.country`, "formatted as a
   ISO 3166-1 alpha-2 country code". For a payment made at a terminal that
   counterparty is the merchant, and its country is where the card was used.

   So the geolocation decides WHETHER the payment happened somewhere, and the
   counterparty's country says WHERE. A transfer carries no geolocation, and its
   counterparty's country is where the recipient banks — the reader was not
   there, and a friend's IBAN in Spain is not a trip to Spain. Nothing is turned
   from coordinates into a country either: that would be Khipu inferring a place
   the bank did not name.

   The fixtures are bunq's documented payment shape, trimmed to the fields read.
--------------------------------------------------------------------------- */

const realFetch = globalThis.fetch;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** A card payment at a terminal in the Netherlands: a geolocation, and the merchant's country. */
const atTerminal = {
  id: 101, created: "2026-03-14 12:30:01.000000",
  amount: { value: "-4.50", currency: "EUR" }, description: "Coffee bar",
  counterparty_alias: { iban: null, display_name: "Coffee bar", country: "NL" },
  geolocation: { latitude: 52.3676, longitude: 4.9041, altitude: 0, radius: 30 },
};

/** A transfer to someone who banks in Spain: no geolocation, so no country, whatever the alias says. */
const transfer = {
  id: 102, created: "2026-03-15 09:00:00.000000",
  amount: { value: "-20.00", currency: "EUR" }, description: "Dinner",
  counterparty_alias: { iban: "ES0000000000000000000000", display_name: "A friend", country: "ES" },
  geolocation: null,
};

/** A geolocation bunq left at zero — what a request with no position sends — states no place. */
const zeroed = {
  ...atTerminal, id: 103, description: "Online shop",
  counterparty_alias: { iban: null, display_name: "Online shop", country: "IE" },
  geolocation: { latitude: 0, longitude: 0, altitude: 0, radius: 0 },
};

/** A geolocation, but a counterparty country that is not alpha-2 ("000" is bunq's own "unknown"). */
const unknownCountry = {
  ...atTerminal, id: 104, description: "Market stall",
  counterparty_alias: { iban: null, display_name: "Market stall", country: "000" },
};

function fakeBunq(payments: unknown[]): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/installation") return json({ Response: [{ Token: { token: "inst" } }] });
    if (url.pathname === "/v1/device-server") return json({ Response: [{ Id: { id: 1 } }] });
    if (url.pathname === "/v1/session-server") {
      return json({ Response: [{ Token: { token: "sess" } }, { UserPerson: { id: 7 } }] });
    }
    if (url.pathname.endsWith("/monetary-account")) {
      return json({ Response: [{ MonetaryAccountBank: {
        id: 9, status: "ACTIVE", description: "Main", currency: "EUR", balance: { value: "100.00" },
        alias: [{ type: "IBAN", value: "NL00BUNQ0000000000" }],
      } }] });
    }
    if (url.pathname.endsWith("/payment")) return json({ Response: payments.map((p) => ({ Payment: p })) });
    return new Response("{}", { status: 404 });
  };
}

async function countries(payments: unknown[]) {
  globalThis.fetch = fakeBunq(payments);
  const result = await bunqAdapter.fetch!({ apiKey: "sandbox_test" }, {});
  return new Map(result.transactions.map((t) => [t.externalId, t.country]));
}

after(() => { globalThis.fetch = realFetch; });

test("A PAYMENT AT A TERMINAL CARRIES THE COUNTRY bunq STATES FOR IT", async () => {
  assert.equal((await countries([atTerminal])).get("101"), "NL");
});

test("a transfer has no geolocation, so its recipient's country is not recorded as where the reader was", async () => {
  assert.equal((await countries([transfer])).get("102"), undefined);
});

test("a geolocation of zeros states no place, so no country is recorded", async () => {
  assert.equal((await countries([zeroed])).get("103"), undefined);
});

test("a country that is not an ISO 3166-1 alpha-2 code is not recorded", async () => {
  assert.equal((await countries([unknownCountry])).get("104"), undefined);
});
