/* ---------------------------------------------------------------------------
   THE SETTINGS PAGES' READ, AS A SERVICE (khipu-private#258, ADR-0009). Nine imports out of
   `lib/` and `db/` used to sit in `settings/page.tsx`; this is that data, so a
   page is a layout of what it is handed.

   ONE READ PER PANEL, SINCE EACH PANEL IS A ROUTE (khipu-private#413, ADR-0030). It used to
   compose all five panels' data in one call because a hash never reaches the
   server and so the page could not know which panel it was drawing. A tab is a
   path, so the page names its panel and this runs only that panel's reads: the
   rules panel no longer pays for the connection list, nor Preferences for either.

   A COMPOSITION AND NOT A FEATURE. Rules, categories, connections, the AI
   configuration and the profile each have a Service of their own, and an agent
   reads them there with the narrow Permission. This is the screen's view of them
   together: a panel's figures and tables, fetched in parallel. It therefore needs
   `khipu.read`, the Permission that covers every read, and it is a UI read: on
   `UI_ONLY` in the parity test, not in the API spec, because an agent has no use for "what the settings page draws".

   WHAT IS DELIBERATELY NOT HERE. The two expensive, panel-specific reads
   (`ruleDrift`, the securities table, the AI snapshot) stay behind the route
   handlers the panels call when they mount. They stay deferred although each panel
   is a route now: a page that awaits one blocks its first paint on a figure that
   decorates a table, and `settings-cost.test.ts` still names them.

   THE REGISTRIES ARE STATIC DESCRIPTORS, handed over as plain data. The tax
   packs and the source adapters are modules the page used to import; the page
   needs only what each one DECLARES (a name, the fields to ask), and a function
   or an icon cannot cross into a client component anyway.

   THE RULES ARE SORTED HERE FOR DISPLAY and not in the repository:
   `src/domain/rules.ts` § list returns INSERTION order on purpose, because
   `applyRules` sorts by priority itself over twelve thousand rows and an
   `ORDER BY priority` in the query would look like the guarantee and get that
   sort deleted. This is a display sort.
--------------------------------------------------------------------------- */
import { getAiConfig, aiSpend } from "@/lib/ai/config";
import { inferTakeHomePay, listCategories, type TakeHomeInference } from "@/lib/categories";
import { securityCoverage } from "@/lib/prices/sync";
import { getProfile } from "@/lib/profile";
import { listRules } from "@/lib/rules";
import { listConnections } from "@/lib/sources/credentials";
import { ADAPTERS } from "@/lib/sources/registry";
import { isApiAdapter, type SourceAdapter } from "@/lib/sources/types";
import { jurisdictionOptions, JURISDICTIONS } from "@/lib/tax/registry";
import { defineOperation, type Ctx } from "./operation";
import { getBankApplication, type BankApplicationView } from "./bank-application";
import { bankConnectReadiness, listBankConnections, type BankConnectReadiness, type BankConnections } from "./bank-connections";

/** What the Connected section draws for one institution: declared data, no functions. */
export type ApiSourceDescriptor = Pick<
  SourceAdapter, "id" | "name" | "description" | "setupHint" | "capabilities" | "backfill"
> & { credentialFields: NonNullable<SourceAdapter["credentialFields"]> };

/** The panels, which are `SETTINGS_PANELS`' keys (a test holds the two together). */
export type SettingsPanel = "connections" | "rules" | "providers" | "financial-profile" | "preferences";

/** What each panel draws, tagged so a page can narrow the union with `expectPanel`. */
export type SettingsPanelData =
  | {
    panel: "connections";
    connections: Awaited<ReturnType<typeof listConnections>>;
    apiSources: ApiSourceDescriptor[];
    /** Whether a bank can be connected at all: it needs the reader's own application (#83). */
    bankApplication: BankApplicationView;
    /** The banks connected through the Aggregator, and whether a Consent can be started here. */
    bank: BankConnections;
    /** Defaults the country picker. Null: the reader has not said, so the picker asks. */
    residence: string | null;
  }
  | {
    panel: "rules";
    categories: Awaited<ReturnType<typeof listCategories>>;
    /** By priority, lowest first. */
    rules: Awaited<ReturnType<typeof listRules>>;
    transactionCount: number;
  }
  | {
    panel: "providers";
    connections: Awaited<ReturnType<typeof listConnections>>;
    aiConfig: Awaited<ReturnType<typeof getAiConfig>>;
    spend: Awaited<ReturnType<typeof aiSpend>>;
    /** Instruments with a listing matched, of all of them. Two integers, not the table. */
    coverage: { resolved: number; total: number; misrouted: number };
    /** The setup card's two reads (#83): the application, and the redirect URL to whitelist. No key in either. */
    bankApplication: BankApplicationView;
    redirect: BankConnectReadiness;
  }
  | {
    panel: "financial-profile";
    profile: Awaited<ReturnType<typeof getProfile>>;
    jurisdictions: ReturnType<typeof jurisdictionOptions>;
    /** What to ask per residence, by pack code. */
    fieldsByCode: Record<string, (typeof JURISDICTIONS)[number]["fields"]>;
    /** What Budget reads as take-home pay when none is set: a figure or why there is none (khipu-private#438). */
    inferredTakeHome: TakeHomeInference;
  }
  | { panel: "preferences"; profile: Awaited<ReturnType<typeof getProfile>> };

/** Narrow a read to the panel the page asked for. A mismatch is a bug in the page. */
export function expectPanel<K extends SettingsPanel>(
  data: SettingsPanelData, panel: K,
): Extract<SettingsPanelData, { panel: K }> {
  if (data.panel !== panel) throw new Error(`asked for the ${panel} panel and got ${data.panel}`);
  return data as Extract<SettingsPanelData, { panel: K }>;
}

export const getSettings = defineOperation({
  name: "getSettings",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, input: { panel: SettingsPanel }): Promise<SettingsPanelData> => {
    const { scope } = ctx;
    switch (input.panel) {
      case "connections": {
        /* A COUNT OF INSTITUTIONS, NOT OF STORED CREDENTIALS: `connections` also
           holds the model provider and the price feed, neither of which is a bank. */
        const apiSources: ApiSourceDescriptor[] = ADAPTERS.filter(isApiAdapter).map((a) => ({
          id: a.id, name: a.name, description: a.description, setupHint: a.setupHint,
          capabilities: a.capabilities, backfill: a.backfill, credentialFields: a.credentialFields,
        }));
        const [connections, bankApplication, bank, profile] = await Promise.all([
          listConnections(scope), getBankApplication(ctx, undefined), listBankConnections(ctx, undefined), getProfile(scope),
        ]);
        return { panel: "connections", connections, apiSources, bankApplication, bank, residence: profile.residence };
      }
      case "rules": {
        const [categories, allRules, counts] = await Promise.all([
          listCategories(scope), listRules(scope), scope.store.reports.counts(),
        ]);
        return {
          panel: "rules", categories,
          rules: [...allRules].sort((a, b) => a.priority - b.priority),
          transactionCount: counts.transactions,
        };
      }
      case "providers": {
        const [connections, aiConfig, spend, coverage, bankApplication] = await Promise.all([
          listConnections(scope), getAiConfig(scope), aiSpend(scope), securityCoverage(scope),
          getBankApplication(ctx, undefined),
        ]);
        return { panel: "providers", connections, aiConfig, spend, coverage, bankApplication, redirect: bankConnectReadiness() };
      }
      case "financial-profile": {
        const [profile, inferredTakeHome] = await Promise.all([getProfile(scope), inferTakeHomePay(scope)]);
        return {
          panel: "financial-profile", profile,
          jurisdictions: jurisdictionOptions(),
          fieldsByCode: Object.fromEntries(JURISDICTIONS.map((j) => [j.code, j.fields])),
          inferredTakeHome,
        };
      }
      case "preferences":
        return { panel: "preferences", profile: await getProfile(scope) };
    }
  },
});
