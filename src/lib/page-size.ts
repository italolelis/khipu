/**
 * The rows-per-page sizes, in one place.
 *
 * Shared because the CONTROL and the QUERY must agree: a size the picker offers
 * and the server refuses is a control that silently does nothing. It lives here
 * rather than in either of them because `ui/data-table` is a generic primitive
 * that should not import a feature module, and the query module must not import
 * a React component.
 */
export const PAGE_SIZES = [10, 25, 50, 100];

/**
 * The default, and what an unrecognised `?size=` falls back to.
 *
 * TWENTY-FIVE, AND IT WAS FIFTY, and the change is measured rather than a matter of
 * taste. Every paged table in the app renders a row at about 55px, so a fifty-row
 * page is roughly 2,750px of table on its own — which put Realised at 3.8 screens
 * and Transactions at 3.6, against the 2.5-screen budget docs/concepts/design.md sets and, until
 * now, only tested on the overview.
 *
 * A LONG TABLE'S LENGTH IS ITS PAGE SIZE. It is not several questions on one
 * scroll, so no split fixes it and none should be invented: Realised remains one
 * record of sales and Transactions one list of rows. This is the only lever, and
 * both screens still offer the reader 50 and 100 through their own picker.
 *
 * Shared by all three on purpose — Transactions, Realised, and the positions table.
 * Paged tables defaulting to different sizes is a difference a reader can see and
 * nobody can explain.
 */
export const DEFAULT_PAGE_SIZE = 25;
