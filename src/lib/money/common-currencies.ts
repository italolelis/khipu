/* ---------------------------------------------------------------------------
   The currencies a person is offered when they are asked to pick one.

   MOVED OUT OF `ProfileForm` so the first-run step (khipu-private#307) and Settings offer the
   SAME list: two copies would drift, and a reporting currency one screen offers
   and the other does not is a way to be stuck with a choice nobody can undo.
   These are the ones Khipu can convert; `ISO_CURRENCIES` is the wider standard
   list, which an account may use but a report should not be totalled in.
--------------------------------------------------------------------------- */
export const COMMON_CURRENCIES: readonly string[] = [
  "EUR", "USD", "GBP", "CHF", "BRL", "CAD", "AUD", "NZD", "JPY", "SEK", "NOK",
  "DKK", "PLN", "CZK", "HUF", "RON", "BGN", "TRY", "ZAR", "MXN", "ARS", "CLP",
  "COP", "INR", "SGD", "HKD", "CNY", "KRW", "ILS", "AED",
];
