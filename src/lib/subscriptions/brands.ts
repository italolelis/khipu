/* ---------------------------------------------------------------------------
   Well-known services, and the domain their logo lives on.

   WHY A LIST IS THE RIGHT ANSWER HERE, when a hardcoded list was the wrong
   answer for currencies. The currency list was wrong because ISO 4217 already
   exists and the runtime ships it — any copy would be a worse version of
   something authoritative. There is no registry of consumer subscriptions. So
   the choice is not "list versus standard", it is "list versus nothing", and
   nothing means the reader types "Youtube Premium" and gets a grey letter Y.

   IT IS ALSO A DIFFERENT KIND OF CLAIM FROM THE ONE I REFUSED TO MAKE. The
   normaliser deliberately never guesses a domain from a bank descriptor, because
   deriving "of.com" from a merchant called OF would fetch a stranger's favicon
   and present it as the brand. That is a guess about an arbitrary string. This is
   a fact about a named company: `netflix → netflix.com` is either right or wrong,
   it is right, and a test asserts it. Reference data, not inference.

   AND THE COST OF BEING WRONG IS DIFFERENT AGAIN. A wrong notice period is a
   wrong date somebody plans around. A wrong cancellation link is a phishing page.
   A wrong logo is a wrong picture on a row, which the reader can see is wrong and
   fix by typing a domain. The bar for this one is genuinely lower, and pretending
   otherwise would mean shipping a list of grey letters.

   MATCHING IS ON THE LEADING TOKENS ONLY, longest first. "Youtube Premium"
   resolves; "Netflix and Chill Bar" does not, because the brand has to start the
   name rather than merely appear in it. Anything the reader types into the
   website field always wins over this.

   Extending it is a one-line addition, and the list is deliberately shallow: a
   service nobody would recognise from its name alone does not belong here,
   because the whole value is that the reader recognises the mark.
--------------------------------------------------------------------------- */

/**
 * Brand key → host. Keys are lowercase, space-separated, and may be multi-word;
 * the longest matching key wins so "prime video" beats "prime".
 *
 * Hosts are the site the logo lives on, not necessarily the marketing domain —
 * what matters is that it serves a favicon.
 */
export const BRANDS: Record<string, string> = {
  // Video
  netflix: "netflix.com",
  "disney plus": "disneyplus.com",
  disneyplus: "disneyplus.com",
  disney: "disneyplus.com",
  "prime video": "primevideo.com",
  "amazon prime": "primevideo.com",
  "apple tv": "tv.apple.com",
  appletv: "tv.apple.com",
  youtube: "youtube.com",
  hbo: "hbo.com",
  max: "max.com",
  paramount: "paramountplus.com",
  peacock: "peacocktv.com",
  crunchyroll: "crunchyroll.com",
  mubi: "mubi.com",
  dazn: "dazn.com",
  sky: "sky.com",
  wow: "wowtv.de",
  rtl: "rtlplus.com",
  joyn: "joyn.de",
  magentatv: "telekom.de",
  twitch: "twitch.tv",
  vimeo: "vimeo.com",
  plex: "plex.tv",

  // Music and audio
  spotify: "spotify.com",
  "apple music": "music.apple.com",
  deezer: "deezer.com",
  tidal: "tidal.com",
  soundcloud: "soundcloud.com",
  bandcamp: "bandcamp.com",
  audible: "audible.com",
  storytel: "storytel.com",
  blinkist: "blinkist.com",

  // Apple, Google, Microsoft, Amazon
  apple: "apple.com",
  icloud: "apple.com",
  "apple one": "apple.com",
  "google one": "one.google.com",
  google: "google.com",
  microsoft: "microsoft.com",
  office: "microsoft.com",
  "microsoft 365": "microsoft.com",
  xbox: "xbox.com",
  amazon: "amazon.com",
  kindle: "amazon.com",

  // Software and productivity
  adobe: "adobe.com",
  "creative cloud": "adobe.com",
  notion: "notion.so",
  figma: "figma.com",
  canva: "canva.com",
  slack: "slack.com",
  zoom: "zoom.us",
  dropbox: "dropbox.com",
  evernote: "evernote.com",
  todoist: "todoist.com",
  linear: "linear.app",
  miro: "miro.com",
  airtable: "airtable.com",
  grammarly: "grammarly.com",
  lastpass: "lastpass.com",
  "1password": "1password.com",
  bitwarden: "bitwarden.com",
  dashlane: "dashlane.com",
  setapp: "setapp.com",

  // Developer and hosting
  github: "github.com",
  gitlab: "gitlab.com",
  jetbrains: "jetbrains.com",
  vercel: "vercel.com",
  netlify: "netlify.com",
  cloudflare: "cloudflare.com",
  digitalocean: "digitalocean.com",
  hetzner: "hetzner.com",
  linode: "linode.com",
  backblaze: "backblaze.com",
  synology: "synology.com",
  namecheap: "namecheap.com",
  godaddy: "godaddy.com",
  ionos: "ionos.de",
  strato: "strato.de",

  // AI
  openai: "openai.com",
  chatgpt: "openai.com",
  anthropic: "anthropic.com",
  claude: "claude.ai",
  perplexity: "perplexity.ai",
  midjourney: "midjourney.com",
  cursor: "cursor.com",
  copilot: "github.com",
  openrouter: "openrouter.ai",
  elevenlabs: "elevenlabs.io",

  // VPN and privacy
  nordvpn: "nordvpn.com",
  expressvpn: "expressvpn.com",
  surfshark: "surfshark.com",
  mullvad: "mullvad.net",
  proton: "proton.me",
  protonmail: "proton.me",

  // Learning and news
  duolingo: "duolingo.com",
  babbel: "babbel.com",
  coursera: "coursera.org",
  udemy: "udemy.com",
  skillshare: "skillshare.com",
  masterclass: "masterclass.com",
  medium: "medium.com",
  substack: "substack.com",
  nytimes: "nytimes.com",
  guardian: "theguardian.com",
  economist: "economist.com",
  "financial times": "ft.com",
  spiegel: "spiegel.de",
  zeit: "zeit.de",
  handelsblatt: "handelsblatt.com",
  faz: "faz.net",

  // Fitness and health
  strava: "strava.com",
  whoop: "whoop.com",
  garmin: "garmin.com",
  fitbit: "fitbit.com",
  peloton: "onepeloton.com",
  freeletics: "freeletics.com",
  gymondo: "gymondo.com",
  "urban sports club": "urbansportsclub.com",
  urbansports: "urbansportsclub.com",
  mcfit: "mcfit.com",
  fitx: "fitx.de",
  "john reed": "johnreed.fitness",
  headspace: "headspace.com",
  calm: "calm.com",
  oura: "ouraring.com",

  // Gaming
  playstation: "playstation.com",
  nintendo: "nintendo.com",
  steam: "steampowered.com",
  "epic games": "epicgames.com",
  ubisoft: "ubisoft.com",
  "ea play": "ea.com",
  "game pass": "xbox.com",

  // Creators and marketplaces
  patreon: "patreon.com",
  onlyfans: "onlyfans.com",
  ko_fi: "ko-fi.com",
  etsy: "etsy.com",
  ebay: "ebay.com",

  // Telecoms and utilities
  telekom: "telekom.de",
  vodafone: "vodafone.com",
  o2: "o2online.de",
  congstar: "congstar.de",
  "1und1": "1und1.de",
  aldi: "alditalk.de",
  alditalk: "alditalk.de",
  lebara: "lebara.com",
  vattenfall: "vattenfall.de",
  eon: "eon.de",

  // Transport
  "deutsche bahn": "bahn.de",
  bahn: "bahn.de",
  bvg: "bvg.de",
  tier: "tier.app",
  lime: "li.me",
  bolt: "bolt.eu",
  uber: "uber.com",
  freenow: "free-now.com",
  miles: "miles-mobility.com",
  sixt: "sixt.de",
  getaround: "getaround.com",

  // Money
  bunq: "bunq.com",
  revolut: "revolut.com",
  n26: "n26.com",
  wise: "wise.com",
  trading212: "trading212.com",
  "trade republic": "traderepublic.com",
  scalable: "scalable.capital",
  klarna: "klarna.com",
  paypal: "paypal.com",
  nubank: "nubank.com.br",
  ing: "ing.de",
  amex: "americanexpress.com",
  "american express": "americanexpress.com",
};

/** Brand keys longest-first, so "prime video" is tried before "prime". */
const KEYS = Object.keys(BRANDS).sort((a, b) => b.length - a.length);

/**
 * The host for a service's logo, from its name alone.
 *
 * Matches only where the brand STARTS the name: "Youtube Premium" resolves and
 * "Netflix and Chill Bar" does not, because a brand merely appearing inside a
 * name is not evidence that the name is that brand's.
 */
export function brandDomain(name: string): string | null {
  const normalised = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalised) return null;

  for (const key of KEYS) {
    // Whole name, or the brand followed by a word boundary. `startsWith(key)`
    // alone would match "spotifyx" and "applebees".
    if (normalised === key || normalised.startsWith(`${key} `)) return BRANDS[key]!;
  }
  return null;
}
