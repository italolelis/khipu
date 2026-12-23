# Wrapped

Once a year, Khipu tells you the story of your money as a short run of cards: what
came in, what you spent and where, the months that stood out, where you paid, your
subscriptions, how your investments did, and an animal for how you handle money.
The decision is [ADR-0042](../adr/0042-a-wrapped-year-is-frozen-when-the-reader-wraps-it.md);
the full design, with the reasoning behind each card, is
[the proposal](../research/wrapped-proposal.md).

## When a year opens

Every reader on an instance shares one date, the **Wrapped cutoff**, set with
[`KHIPU_WRAPPED_CUTOFF`](../reference/environment.md#behaviour) as `MM-DD` (default
`12-22`). A year's story covers 1 January to the cutoff, by transaction date, and
the year opens the day after. Before then the year does not exist: its page and
its API answer `404`. Once open, a year never closes, so you can wrap it in
January. 2026 is the first year with a story; 2025 is only the year it is compared
against.

From the day a year opens, the Overview shows one notice that it is ready to wrap.
The notice goes when you wrap the year or dismiss it, and a dismissed notice stays
dismissed. Insights lists every open year, wrapped or not, so you can open last
year's story again.

## Wrapping freezes the year

Pressing **Wrap** syncs your connected Sources one last time and refreshes prices.
It then computes the year's facts and stores them, and from then on they never
change. A later import, a new Rule or a corrected price changes Cashflow for those
months but not the story. Neither is wrong: the story says what Khipu knew the day
you wrapped it. A year is wrapped once.

A Source that fails to sync does not stop the wrap. The first card names it. A
figure Khipu cannot defend, such as a savings rate with no income, or a return
while a position is unpriced, leaves its card, and "How we know" on that card says
why.

## A released design never changes

Each year's look lives in its own folder, `src/wrapped/designs/<year>/`, with its
cards, animals, words, styles, share image and fonts. The snapshot records which
design drew it, so a 2026 story still looks like 2026 after 2027 ships. A test pins
the SHA-256 of each released folder. Changing any file in it fails the test, and
the failure says to put a new year in a new folder.

## Sharing

The share sheet draws an image of your animal and the figures you tick, at
1080×1920 or 1080×1080, from the stored year only. You can tick the savings rate,
last year's rate and your investment return, which start ticked, and the number of
countries you paid in and your top Category, which start unticked. Nothing else
can reach the image. It leaves through your own device's share sheet, or as a copy
or a download. Khipu never makes a public link.

## For agents

`GET /wrapped/{year}` and `POST /wrapped/{year}` are in the
[API reference](../reference/api.md#wrapped). The MCP tools `get_wrapped` and
`wrap_year` call them.
