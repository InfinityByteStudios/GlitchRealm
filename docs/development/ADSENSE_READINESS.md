# AdSense readiness notes

Status as of this change. Nothing here activates new advertising, changes the
AdSense account, requests review or alters the publisher ID.

## What exists

- Publisher `ca-pub-7271783548299942` in `ads.txt` (single `DIRECT` line) and
  in `scripts/lib/site.mjs` (`ADSENSE_CLIENT`).
- Auto ads loader plus a Consent Mode default (`ad_*` denied) injected once
  per public page by `applyHeadMetadata` in `scripts/build-content.mjs`, and
  once in the game-detail template. No hand-placed `data-ad-slot` units;
  `check-content-quality` fails the build if one appears.
- `js/cookie-consent.js` updates Consent Mode from the visitor's choice and
  steps aside when Google's own CMP (Funding Choices) is rendered for the
  EEA/UK/Switzerland.

## What this change adds

- New editorial pages (`/editorial/*`, markdown guides) ship **without** the
  loader. Flip `EDITORIAL_ADS_ENABLED` in `scripts/lib/site.mjs` to give them
  the same consent default and loader as the rest of the site. A build check
  keeps the flag and the output in agreement.
- Substantial original content: five game guides, six articles, five
  collections, editorial guidelines, review methodology, corrections policy
  and an advertising disclosure.
- Homepage, catalog and game pages now carry real discovery content (genres,
  collections, related guides) instead of cards alone.

## Open items to resolve before applying or re-applying

1. **`/ads` test page** (`subdomains/pages/info/ads.html`) loads third-party
   ad-network scripts (`nap5k.com`, `gizokraijaw.net`, …). It is `noindex`, but
   it is reachable on the production domain. Remove it (or block it from
   production) before an AdSense review; it was not deleted here because it is
   outside this change's scope.
2. **Consent defaults.** `analytics_storage` defaults to `granted` before the
   visitor chooses. Decide whether that matches the privacy policy for
   EEA/UK visitors, and confirm a Google-certified CMP is active for those
   regions in the AdSense Privacy & messaging settings.
3. **Placements.** If Auto ads stays on, review the Auto ads placement
   settings in AdSense so that no unit appears inside or beside the game frame,
   the Play Now button, fullscreen or pause controls. Prefer excluding game
   pages or the frame area over adding manual units.
4. **Content review.** The owner should read the new editorial copy, in
   particular the policy pages, before publishing.
5. **Verification.** Site ownership, review requests and account changes are
   deliberately left to the owner.
