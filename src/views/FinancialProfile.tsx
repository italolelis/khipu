import { Page, PageTitle } from "@/components/ui/page";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { ProfileForm } from "@/components/settings/ProfileForm";
import type { TakeHomeInference } from "@/lib/categories";
import type { Profile } from "@/lib/profile";
import type { Jurisdiction } from "@/lib/tax/types";

/* ---------------------------------------------------------------------------
   Settings → Financial profile, as the route's page hands it its data (khipu-private#436).

   A VIEW AND NOT THE PAGE'S OWN MARKUP so the render harness can draw the tab from a
   fixture, with no database and no scope: the page is an async server component that
   loads, and this takes plain props. The tab stays a title route (`TITLE_ROUTES`):
   it reports no figure of its own, and its three cards are what it is for.
--------------------------------------------------------------------------- */

export function FinancialProfile({ profile, jurisdictions, fieldsByCode, inferredTakeHome }: {
  profile: Profile;
  jurisdictions: Array<{ code: string; name: string }>;
  fieldsByCode: Record<string, Jurisdiction["fields"]>;
  inferredTakeHome?: TakeHomeInference;
}) {
  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <SettingsShell panel="financial-profile" hint={profile.residence ?? undefined}>
        <ProfileForm profile={profile} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode}
          inferredTakeHome={inferredTakeHome} />
      </SettingsShell>
    </Page>
  );
}
