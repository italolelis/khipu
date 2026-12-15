import { YourSituation } from "@/views/YourSituation";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* Settings → Your situation: three read-first cards (khipu-private#436). The tax packs are handed
   over as declared data, never modules. */
export default async function SettingsSituationPage() {
  const { profile, jurisdictions, fieldsByCode, inferredTakeHome } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "situation" }),
    "situation");

  return <YourSituation profile={profile} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode}
    inferredTakeHome={inferredTakeHome} />;
}
