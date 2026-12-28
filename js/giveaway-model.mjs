// Shared public status and URL contract (browser, Netlify Edge and server).
export const SITE = 'https://glitchrealm.ca';
export const LEGAL = 'https://legal.glitchrealm.ca/';
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DIRECTORY_STATUSES = ['scheduled', 'active', 'closed', 'drawing', 'completed', 'cancelled'];
export const PUBLIC_STATUSES = [...DIRECTORY_STATUSES, 'archived'];
export const validSlug = (slug) => typeof slug === 'string' && slug.length <= 96 && SLUG.test(slug);
export const giveawayUrl = (slug) => `${SITE}/giveaways/${slug}`;
export const isPublished = (data) => Boolean(data && PUBLIC_STATUSES.includes(data.status));

export function httpsUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, SITE);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function giveawayStatus(giveaway, now = Date.now()) {
  if (!isPublished(giveaway)) return 'draft';
  if (!['scheduled', 'active'].includes(giveaway.status)) return giveaway.status;
  const opens = giveaway.opensAt?.toMillis?.();
  const closes = giveaway.closesAt?.toMillis?.();
  if (!Number.isFinite(opens) || !Number.isFinite(closes) || closes <= opens || now >= closes) return 'closed';
  return now < opens ? 'scheduled' : 'active';
}

// ISO 3166-1 alpha-2 codes. Names are localized by Intl.DisplayNames on the site.
export const COUNTRIES = new Set(`
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU
MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB
SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY
UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.trim().split(/\s+/));
