import { YourSituation } from "@/views/YourSituation";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* Settings → Your situation: three read-first cards (khipu-private#436). */
export default async function SettingsSituationPage() {
  const { profile, countries, inferredTakeHome } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "situation" }),
    "situation");

  return <YourSituation profile={profile} countries={countries} inferredTakeHome={inferredTakeHome} />;
}
