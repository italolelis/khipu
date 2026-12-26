import { Page, PageTitle } from "@/components/ui/page";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { ProfileForm } from "@/components/settings/ProfileForm";
import type { TakeHomeInference } from "@/lib/categories";
import type { Profile } from "@/lib/profile";

/* ---------------------------------------------------------------------------
   Settings → Your situation, as the route's page hands it its data (khipu-private#436).

   A VIEW AND NOT THE PAGE'S OWN MARKUP so the render harness can draw the tab from a
   fixture, with no database and no scope: the page is an async server component that
   loads, and this takes plain props. The tab stays a title route (`TITLE_ROUTES`):
   it reports no figure of its own, and its three cards are what it is for.
--------------------------------------------------------------------------- */

export function YourSituation({ profile, countries, inferredTakeHome }: {
  profile: Profile;
  countries: Array<{ code: string; name: string }>;
  inferredTakeHome?: TakeHomeInference;
}) {
  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <SettingsShell panel="situation" hint={profile.residence ?? undefined}>
        <ProfileForm profile={profile} countries={countries}
          inferredTakeHome={inferredTakeHome} />
      </SettingsShell>
    </Page>
  );
}
