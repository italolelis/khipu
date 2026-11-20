import { FinancialProfile } from "@/views/FinancialProfile";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* Settings → Financial profile: three read-first cards (khipu-private#436). The tax packs are handed
   over as declared data, never modules. */
export default async function SettingsFinancialProfilePage() {
  const { profile, jurisdictions, fieldsByCode, inferredTakeHome } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "financial-profile" }),
    "financial-profile");

  return <FinancialProfile profile={profile} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode}
    inferredTakeHome={inferredTakeHome} />;
}
