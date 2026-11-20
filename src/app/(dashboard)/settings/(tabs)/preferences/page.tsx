import { SettingsShell } from "@/components/settings/SettingsShell";
import { Page, PageTitle } from "@/components/ui/page";
import { AppPreferences } from "@/components/settings/AppPreferences";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* Settings → Preferences. NO CARD: the rows carry their own groups (Display, AI),
   and a "Display" card around them repeated the first group's name over a box in
   a box. */
export default async function SettingsPreferencesPage() {
  const { profile } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "preferences" }), "preferences");

  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <SettingsShell panel="preferences">
        <AppPreferences preferences={profile.preferences} currency={profile.currency} />
      </SettingsShell>
    </Page>
  );
}
