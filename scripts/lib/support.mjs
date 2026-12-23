/**
 * GlitchRealm — Support Center.
 *
 * Articles live here as data and are rendered to static HTML at build time:
 *   /support                    index: search, categories, every article card
 *   /support/<slug>             one page per article
 *
 * Content rules: only describe features that exist in this repository, link to
 * the legal pages instead of restating them, and promise no response times,
 * policies or addresses that are not already published elsewhere on the site.
 */

import { ORIGIN, breadcrumbNode } from './site.mjs';
import { escapeHtml } from './editorial.mjs';
import { documentShell, formatDate } from './editorial-render.mjs';

const esc = escapeHtml;

/** Date the articles were last checked against the site. */
export const SUPPORT_REVIEWED = '2026-12-09';

export const SUBMIT_URL = 'https://forms.glitchrealm.ca/';
const LEGAL = 'https://legal.glitchrealm.ca';
const STATUS = 'https://status.glitchrealm.ca/';

export const SUPPORT_CATEGORIES = [
  { id: 'getting-started', name: 'Getting started', blurb: 'What GlitchRealm is and how the pieces fit together.' },
  { id: 'playing-games', name: 'Browsing and playing games', blurb: 'Find a game, read its page and launch it.' },
  { id: 'game-troubleshooting', name: 'Game troubleshooting', blurb: 'Games that will not load, links that fail, browser problems.' },
  { id: 'submissions', name: 'Game submissions', blurb: 'Submitting a game and what happens after.' },
  { id: 'creators', name: 'Developer and creator support', blurb: 'Listing corrections, artwork and your developer tools.' },
  { id: 'community', name: 'Community discussions', blurb: 'Reading, posting and why a post may not show.' },
  { id: 'reporting', name: 'Reporting content', blurb: 'Report a post, a game, or a copyright problem.' },
  { id: 'accounts', name: 'Accounts and guest sessions', blurb: 'How guest sessions and existing accounts work.' },
  { id: 'donations', name: 'Donations', blurb: 'How to support GlitchRealm and where to ask about it.' },
  { id: 'privacy-safety', name: 'Privacy and safety', blurb: 'Cookies, ads, data and staying safe while you play.' },
  { id: 'website', name: 'General website troubleshooting', blurb: 'Pages that look wrong, load slowly or will not open.' },
];

/**
 * Block grammar: { h } heading, { p } paragraph, { ul } / { ol } lists,
 * { note } highlighted tip. Inline `**bold**` and [text](href) are supported.
 */
export const SUPPORT_ARTICLES = [
  {
    slug: 'getting-started',
    category: 'getting-started',
    title: 'Getting started on GlitchRealm',
    description: 'What GlitchRealm is, what you can do without an account and where to go next.',
    featured: true,
    related: ['find-and-play-games', 'accounts-and-guest-sessions', 'contact-the-right-team'],
    body: [
      { p: ['GlitchRealm is a free library of browser games with a cyberpunk look. It combines games made by InfinityByte Studios and NanoShade Studios with games submitted by independent creators, plus a community feed, guides and editorial articles about browser gaming.'] },
      { h: 'What you can do without an account' },
      { ul: [
        'Browse the [games library](/games) and open any game page.',
        'Play a game in the GlitchRealm Player on its game page.',
        'Read the [community feed](/community), the [guides](/guides) and the [editorial section](/editorial).',
      ] },
      { h: 'What needs an account' },
      { p: ['Posting, voting and replying in the community, and leaving game reviews, use a guest session that your browser creates automatically. There is no sign-in screen on glitchrealm.ca. See [Accounts and guest sessions](/support/accounts-and-guest-sessions) for what that means.'] },
      { h: 'Where things live' },
      { ul: [
        'Games, guides, community and this Support Center are on glitchrealm.ca.',
        'Legal documents are on [legal.glitchrealm.ca](' + LEGAL + ').',
        'Service status is published at [status.glitchrealm.ca](' + STATUS + ').',
      ] },
      { p: ['New here? Open the [games library](/games), pick a title and read its controls before you press Play.'] },
    ],
  },
  {
    slug: 'find-and-play-games',
    category: 'playing-games',
    title: 'How to find and play a game',
    description: 'Search and filter the games library, open a game page and launch the game in your browser.',
    featured: true,
    related: ['reading-a-game-page', 'game-will-not-load', 'browser-compatibility'],
    body: [
      { h: 'Find a game' },
      { ol: [
        'Open the [games library](/games).',
        'Use the search box to look for a title, a creator name or a genre tag, and the filters to narrow the list by genre.',
        'Select a card to open the game page. Every game has its own page.',
      ] },
      { h: 'Launch it' },
      { p: ['The game loads in the GlitchRealm Player on its page, with the controls and tips below it. Use the player buttons to reload, go fullscreen or open the game in a new tab. Games are hosted by their creators, and some can only be played on their own site.'] },
      { h: 'Before you start' },
      { ul: [
        'Read the controls on the game page. A game that seems frozen is often waiting for a key.',
        'Click once inside the game window so the browser sends keyboard input to it.',
        'If sound is missing, click inside the game; browsers block audio until you interact.',
      ] },
      { p: ['For a longer walkthrough of controls, fullscreen and saves, read the guide [How to play browser games](/guides/how-to-play-browser-games).'] },
    ],
  },
  {
    slug: 'reading-a-game-page',
    category: 'playing-games',
    title: 'Reading a game page',
    description: 'What each section of a GlitchRealm game page means and where its information comes from.',
    related: ['incorrect-game-information', 'find-and-play-games'],
    body: [
      { p: ['A game page collects what the creator told us about the game. Sections only appear when there is something to show, so two pages can look different.'] },
      { ul: [
        '**Game details** lists the creator and genre tags.',
        '**About this game** is the creator\'s own description.',
        '**How to play** and **Controls** explain the objective and the inputs.',
        '**Tips** and **FAQ** are short notes about the game itself.',
        '**More GlitchRealm games** links to other titles in the library.',
      ] },
      { h: 'Who wrote it' },
      { p: ['Descriptions for community games come from the creator\'s submission. GlitchRealm does not write ratings or reviews on a game\'s behalf. If something on a page is wrong, see [Reporting incorrect game information](/support/incorrect-game-information).'] },
    ],
  },
  {
    slug: 'game-will-not-load',
    category: 'game-troubleshooting',
    title: 'A game will not load or shows a blank screen',
    description: 'Step-by-step fixes for games that do not start, stay blank or freeze while loading.',
    featured: true,
    related: ['broken-game-link', 'embedded-game-problems', 'browser-compatibility'],
    body: [
      { p: ['Work through these in order. The first three solve most problems.'] },
      { ol: [
        '**Reload the game** with the reload button under the player. One failed file request can leave a blank canvas.',
        '**Try another browser.** If it works there, a setting or extension in the first browser is the cause.',
        '**Pause extensions for the game\'s site.** Ad and privacy blockers sometimes block scripts or fonts a game needs. Allow glitchrealm.ca and the game\'s own address.',
        '**Check pop-ups.** If opening a game in a new tab does nothing, your browser may have blocked the new tab. Allow pop-ups for glitchrealm.ca.',
        '**Clear site data for the game\'s address only.** This resets a corrupted save without touching other sites.',
        '**Check your connection.** Games load files as you play, so a weak connection can stall a level.',
      ] },
      { h: 'If it still fails' },
      { p: ['Check [service status](' + STATUS + ') to see whether GlitchRealm is having problems. If the status is normal, the game itself may be down: games are hosted by their creators. Use [Broken game link](/support/broken-game-link) to tell us, and include the game name, your browser and what you saw.'] },
    ],
  },
  {
    slug: 'broken-game-link',
    category: 'game-troubleshooting',
    title: 'Reporting a broken game link',
    description: 'What to do when a game shows an error page, a missing site or the wrong game.',
    related: ['game-will-not-load', 'contact-the-right-team'],
    body: [
      { p: ['Each game is hosted by its creator or on a GlitchRealm subdomain. If the creator moves or removes the game, the game can stop working even though the page here still exists.'] },
      { h: 'Check first' },
      { ul: [
        'Reload once and try a second browser to rule out a local problem.',
        'Note what you see: an error page, a different site, or a game that loads but is the wrong one.',
      ] },
      { h: 'Tell us' },
      { p: ['Email [support@glitchrealm.ca](mailto:support@glitchrealm.ca) or use the [contact page](/contact). Include:'] },
      { ul: [
        'the game page address (for example glitchrealm.ca/game/…),',
        'the address the game opened in a new tab, if one loaded,',
        'what you expected and what happened.',
      ] },
      { note: 'If you are the creator and your game moved, send the new address from the same account you submitted with, and use developers@glitchrealm.ca.' },
    ],
  },
  {
    slug: 'embedded-game-problems',
    category: 'game-troubleshooting',
    title: 'Controls, sound and fullscreen problems inside a game',
    description: 'Fix games that ignore the keyboard, play no sound or break when you go fullscreen.',
    related: ['game-will-not-load', 'browser-compatibility'],
    body: [
      { h: 'The game ignores the keyboard' },
      { p: ['Click once inside the game window. Browsers send key presses only to the element that has focus. If you came back from another tab, click again.'] },
      { h: 'No sound' },
      { ul: [
        'Click inside the game. Browsers block audio until you interact with the page.',
        'Check that the tab is not muted and the game\'s own sound setting is on.',
      ] },
      { h: 'Fullscreen' },
      { p: ['Use the fullscreen button under the GlitchRealm Player (Escape exits), the game\'s own fullscreen button, or F11 on Windows and Linux. Entering or leaving fullscreen can resize or restart a game. On iPhone, Safari does not offer the same fullscreen support as desktop browsers, so some games stay letterboxed.'] },
      { h: 'Mouse look and pointer lock' },
      { p: ['First-person games ask to lock the pointer. Allow it. Press Escape to release the mouse.'] },
      { p: ['Controller and keyboard tips are in the guide [Controller and keyboard setup](/guides/controller-keyboard-setup).'] },
    ],
  },
  {
    slug: 'browser-compatibility',
    category: 'game-troubleshooting',
    title: 'Browser compatibility',
    description: 'Which browsers to use for GlitchRealm games and what to try when one behaves differently.',
    related: ['game-will-not-load', 'website-troubleshooting'],
    body: [
      { p: ['GlitchRealm games are built for current desktop and mobile versions of Chrome, Edge, Firefox and Safari. Individual games may use features such as WebGL or WebAssembly, which older browsers lack.'] },
      { ul: [
        'Update your browser before you troubleshoot anything else.',
        'Turn on hardware acceleration in the browser settings. Without it, 3D games can be very slow or blank.',
        'If a game fails in one browser, test it in another and report which pair worked and failed.',
        'Private windows disable extensions by default, which makes them a quick test for extension conflicts.',
        'Keyboard-heavy games, such as first-person shooters, are designed for desktops. Many do not work well on touch screens.',
      ] },
      { p: ['For slow games on older hardware, see [Low-end performance](/guides/low-end-performance).'] },
    ],
  },
  {
    slug: 'how-to-submit-a-game',
    category: 'submissions',
    title: 'How to submit a game',
    description: 'Where to submit a game, what to prepare and what the review looks at.',
    featured: true,
    related: ['submission-review-and-status', 'update-or-remove-a-game'],
    body: [
      { p: ['Games are submitted through the official [submission form](' + SUBMIT_URL + '). Submitting is free and does not transfer ownership of your game.'] },
      { h: 'Prepare' },
      { ul: [
        'The playable address, over HTTPS.',
        'A title, a short description and a longer description of what the player does.',
        'How-to-play notes: controls and objective.',
        'Genre tags and a landscape cover image.',
        'Optional gameplay screenshots.',
      ] },
      { h: 'Rules' },
      { p: ['You must own the game or hold permission to publish it. Read the [Submission and Review Policy](' + LEGAL + '/submission-policy) and the [Developer Agreement](' + LEGAL + '/developer-agreement) before you submit.'] },
      { p: ['The full checklist, with examples of what makes a submission pass review, is in the guide [Submit a game](/guides/submit-a-game).'] },
    ],
  },
  {
    slug: 'submission-review-and-status',
    category: 'submissions',
    title: 'After you submit: review and status',
    description: 'What happens to a submission, what the outcomes mean and how to follow up.',
    related: ['how-to-submit-a-game', 'update-or-remove-a-game'],
    body: [
      { p: ['A person reviews each submission. A game is published only after it is approved, and only published games appear in the library, on the sitemap and in search.'] },
      { h: 'Outcomes' },
      { ul: [
        '**Approved**: the game is published and gets its own page.',
        '**Changes requested**: we explain what to fix, and you can resubmit.',
        '**Declined**: the game falls outside the policy or the rights could not be confirmed.',
      ] },
      { h: 'Following up' },
      { p: ['If your account has access, the [developer dashboard](/developer-dashboard) lists your games and recent submissions. For a question about a decision, email [developers@glitchrealm.ca](mailto:developers@glitchrealm.ca) with the game title. The [Moderation Policy](' + LEGAL + '/moderation-policy) explains how decisions are made and how to appeal.'] },
      { note: 'A new game can take a little time to appear in the library after approval, because the site is rebuilt to include it.' },
    ],
  },
  {
    slug: 'update-or-remove-a-game',
    category: 'creators',
    title: 'Updating or removing your game',
    description: 'How creators request changes to a listing, new artwork or removal of a published game.',
    related: ['incorrect-game-information', 'missing-game-artwork', 'how-to-submit-a-game'],
    body: [
      { p: ['If you are the creator of a published game, email [developers@glitchrealm.ca](mailto:developers@glitchrealm.ca) from the address linked to your submission. Say which game and exactly what should change.'] },
      { h: 'Typical requests' },
      { ul: [
        'A new Play address after you moved your game.',
        'A corrected description, controls or tags.',
        'A different cover image.',
        'Removing the game from GlitchRealm.',
      ] },
      { p: ['Your creator terms are in the [Developer Agreement](' + LEGAL + '/developer-agreement). Copyright concerns about someone else\'s content follow a separate route; see [Reporting content](/support/reporting-content).'] },
    ],
  },
  {
    slug: 'incorrect-game-information',
    category: 'creators',
    title: 'Reporting incorrect game information',
    description: 'How to flag a wrong description, creator name, tag or control list on a game page.',
    related: ['reading-a-game-page', 'update-or-remove-a-game'],
    body: [
      { p: ['If a game page has the wrong creator, a misleading description, a control that does not exist or tags that do not fit, tell us. We correct listings from the creator\'s information, so the quickest fix is to help us confirm it.'] },
      { ol: [
        'Open [Contact](/contact) or email [support@glitchrealm.ca](mailto:support@glitchrealm.ca).',
        'Give the game page address.',
        'Quote the wrong text and say what it should say.',
        'If you are the creator, mention that and write from the account you submitted with.',
      ] },
      { p: ['Please do not use the community feed for listing corrections; it is not monitored as a support queue.'] },
    ],
  },
  {
    slug: 'missing-game-artwork',
    category: 'creators',
    title: 'Missing or broken game artwork',
    description: 'What to do when a cover image is missing, stretched or fails to load, and how to prepare good artwork.',
    related: ['update-or-remove-a-game', 'browser-compatibility'],
    body: [
      { h: 'If you are a player' },
      { p: ['A missing cover usually means the image address stored for the game no longer works. Reload once, then report the game page address through [Contact](/contact).'] },
      { h: 'If you are the creator' },
      { ul: [
        'Use a landscape image of at least 1280 by 720 pixels, with the title readable at small sizes.',
        'Host the image at a stable HTTPS address, because the listing points to it.',
        'Do not use images you do not have the rights to publish.',
      ] },
      { p: ['To replace artwork, follow [Updating or removing your game](/support/update-or-remove-a-game).'] },
    ],
  },
  {
    slug: 'community-posts-not-appearing',
    category: 'community',
    title: 'Community posts not appearing',
    description: 'Why a post may be missing from the community feed and how to check.',
    featured: true,
    related: ['using-the-community', 'reporting-content'],
    body: [
      { h: 'If the feed looks empty or fails to load' },
      { ul: [
        'The feed loads from the live database. Reload the page, and try again if your connection dropped.',
        'If a message says the feed could not be loaded, that is a loading problem, not an empty community. Use the retry button.',
        'Content blockers can stop the feed script. Allow glitchrealm.ca and reload.',
      ] },
      { h: 'If your own post is missing' },
      { ul: [
        'Check the tag filter and sort order above the feed. A filter hides posts without that tag.',
        'Posts are moderated. A post that breaks the [Code of Conduct](' + LEGAL + '/code-of-conduct) can be hidden.',
        'You hide posts only for yourself with the Hide action. Posts you hid can be restored from the menu next to Create post.',
      ] },
      { p: ['Still missing? Contact [support](/contact) with the post title and when you posted it. Do not repost the same content.'] },
    ],
  },
  {
    slug: 'using-the-community',
    category: 'community',
    title: 'Using the community feed',
    description: 'What belongs in the community, how posting, tags and voting work.',
    related: ['community-posts-not-appearing', 'reporting-content'],
    body: [
      { p: ['The [community feed](/community) is for announcements, update notes, bug reports, feature requests and game discussion. Anyone can read it. Posting, voting and replying need the automatic guest session described in [Accounts and guest sessions](/support/accounts-and-guest-sessions).'] },
      { ul: [
        'Add a clear title and describe the game, the browser and the steps when you report a bug.',
        'Pick a tag so others can find the post. Tags can be filtered above the feed.',
        'Do not post personal information about yourself or others. The feed is public and can appear in search results.',
      ] },
      { p: ['The community is not a support queue. For account, payment or privacy questions use [Contact](/contact).'] },
    ],
  },
  {
    slug: 'reporting-content',
    category: 'reporting',
    title: 'Reporting content',
    description: 'How to report a community post, a game or a copyright problem to the right place.',
    featured: true,
    related: ['community-posts-not-appearing', 'contact-the-right-team'],
    body: [
      { h: 'A community post' },
      { p: ['Open the menu on the post and choose **Report**. Reports go to the moderators. Reporting from the feed needs the same automatic guest session as posting; see [Accounts and guest sessions](/support/accounts-and-guest-sessions) if the menu does not appear.'] },
      { h: 'A game' },
      { p: ['If a game breaks the rules, for example misleading content or material that is not the creator\'s, write to [support@glitchrealm.ca](mailto:support@glitchrealm.ca) with the game page address and what is wrong.'] },
      { h: 'Copyright' },
      { p: ['Copyright notices follow a formal process. Read the [DMCA and Copyright Policy](' + LEGAL + '/copyright-dmca) and send your notice as it describes.'] },
      { h: 'Security problems' },
      { p: ['Report vulnerabilities to [security@glitchrealm.ca](mailto:security@glitchrealm.ca) rather than posting them publicly.'] },
      { p: ['How moderation works and how to appeal a decision is explained in the [Moderation Policy](' + LEGAL + '/moderation-policy).'] },
    ],
  },
  {
    slug: 'accounts-and-guest-sessions',
    category: 'accounts',
    title: 'Accounts and guest sessions',
    description: 'How accounts and guest sessions work on GlitchRealm, why there is no public sign-in screen and what to do if posting or reviews stop working.',
    featured: true,
    related: ['community-posts-not-appearing', 'privacy-and-your-data'],
    body: [
      { p: ['You do not need an account to play. The traditional sign-in and registration screens have been retired from glitchrealm.ca, and there is no password to create or reset here.'] },
      { h: 'Guest sessions' },
      { p: ['When you visit, your browser is given an anonymous guest session automatically. It is what lets you leave game reviews and take part in the community feed. A guest session is not a profile: it has no name, email or password, and it is tied to the browser and device you are using.'] },
      { h: 'Existing accounts' },
      { p: ['Accounts created before the sign-in screens were retired still exist. Account pages such as settings and the developer dashboard appear for those accounts when the browser session is linked to them.'] },
      { h: 'If posting, voting or reviews are unavailable' },
      { ul: [
        'Allow cookies and site data for glitchrealm.ca. The guest session is stored in your browser, so blocking site data stops it.',
        'Private windows and some privacy settings clear it when the window closes, which creates a new guest session next time.',
        'Turn off extensions that block scripts from Google and Firebase for glitchrealm.ca, or try another browser.',
        'Clearing site data for glitchrealm.ca removes your guest session and the posts you hid. Content you already published stays in the community.',
      ] },
      { p: ['For account or data requests, including deletion, use [Contact](/contact). Your rights are described in the [Privacy Policy](' + LEGAL + '/privacy-policy).'] },
    ],
  },
  {
    slug: 'donations',
    category: 'donations',
    title: 'Donating to GlitchRealm',
    description: 'How donations work, where to give and who to ask about a donation.',
    related: ['contact-the-right-team'],
    body: [
      { p: ['GlitchRealm is free to use. Donations are optional and do not unlock games, remove ads for other people or change review decisions.'] },
      { ul: [
        'The [donate page](/donate) lists the current ways to give.',
        'The [Donation Policy](' + LEGAL + '/donation-policy) explains how donations are used.',
        'Refund questions are covered by the [Refund Policy](' + LEGAL + '/refund-policy).',
      ] },
      { p: ['For a donation question that the policies do not answer, email [donations@glitchrealm.ca](mailto:donations@glitchrealm.ca) and include the date and the method you used.'] },
    ],
  },
  {
    slug: 'privacy-and-your-data',
    category: 'privacy-safety',
    title: 'Privacy, cookies and ads',
    description: 'Where to find GlitchRealm\'s privacy, cookie and advertising information and how to manage your choices.',
    related: ['accounts-and-guest-sessions', 'staying-safe'],
    body: [
      { ul: [
        'The [Privacy Policy](' + LEGAL + '/privacy-policy) and [Cookie Policy](' + LEGAL + '/cookie-policy) describe what is collected and why.',
        'Use **Manage Consent** in the footer to change your cookie and advertising choices at any time.',
        'The [Children\'s Privacy notice](' + LEGAL + '/coppa) covers younger players.',
        'How advertising is kept separate from editorial content is described in the [advertising disclosure](/editorial/advertising).',
      ] },
      { p: ['Games hosted by their creators may have their own accounts, storage or privacy rules. Read what a game tells you before you enter personal details.'] },
    ],
  },
  {
    slug: 'staying-safe',
    category: 'privacy-safety',
    title: 'Staying safe while you play',
    description: 'Practical safety habits for browser games and community posts.',
    related: ['privacy-and-your-data', 'reporting-content'],
    body: [
      { ul: [
        'Never share passwords or payment details inside a game or in a post.',
        'Games are not installed; if a page asks you to download a file to play, close it and report it.',
        'Be careful with a game\'s own sign-up screen. It is run by the creator, not GlitchRealm.',
        'Do not post personal information in the community feed.',
        'Grant browser permissions only when they match what the game does, such as pointer lock for a first-person game.',
      ] },
      { p: ['See something unsafe? Follow [Reporting content](/support/reporting-content).'] },
    ],
  },
  {
    slug: 'website-troubleshooting',
    category: 'website',
    title: 'Website not loading or looking wrong',
    description: 'What to try when GlitchRealm pages are slow, unstyled or will not open.',
    related: ['browser-compatibility', 'contact-the-right-team'],
    body: [
      { ol: [
        'Check [service status](' + STATUS + ').',
        'Hard-refresh the page (Ctrl+Shift+R, or Cmd+Shift+R on macOS).',
        'Clear site data for glitchrealm.ca if a page looks unstyled or out of date.',
        'Disable extensions or try a private window. Content blockers can break layout or scripts.',
        'Update your browser and try another one.',
      ] },
      { p: ['If the problem is still there, [contact support](/contact) with the page address, your browser and device, and a screenshot.'] },
    ],
  },
  {
    slug: 'contact-the-right-team',
    category: 'website',
    title: 'Contacting the right team',
    description: 'Which GlitchRealm address or page to use for support, creators, donations, legal and security.',
    featured: true,
    related: ['reporting-content', 'broken-game-link'],
    body: [
      { p: ['These are the addresses already published on the [contact page](/contact) and in the [legal contact information](' + LEGAL + '/legal-contact). Use the most specific one so your message reaches the right person.'] },
      { ul: [
        '**Playing problems, site problems, listing corrections:** [support@glitchrealm.ca](mailto:support@glitchrealm.ca)',
        '**Creators and submissions:** [developers@glitchrealm.ca](mailto:developers@glitchrealm.ca)',
        '**Donations:** [donations@glitchrealm.ca](mailto:donations@glitchrealm.ca)',
        '**Security vulnerabilities:** [security@glitchrealm.ca](mailto:security@glitchrealm.ca)',
        '**Legal notices, privacy and copyright:** [legal@glitchrealm.ca](mailto:legal@glitchrealm.ca), following the relevant policy',
        '**Everything else:** the [contact page](/contact)',
      ] },
      { p: ['A good message names the page, says what you expected, what happened, and includes your browser and device.'] },
    ],
  },
];

// ---------------------------------------------------------------------------
// Validation: a broken article fails the build instead of shipping.
// ---------------------------------------------------------------------------

export function validateSupport() {
  const errors = [];
  const slugs = new Set();
  const cats = new Set(SUPPORT_CATEGORIES.map((c) => c.id));
  for (const a of SUPPORT_ARTICLES) {
    if (slugs.has(a.slug)) errors.push(`duplicate support slug ${a.slug}`);
    slugs.add(a.slug);
    if (!cats.has(a.category)) errors.push(`${a.slug}: unknown category ${a.category}`);
    if (a.description.length < 40) errors.push(`${a.slug}: description too short`);
    if (!a.body.some((block) => block.h)) { /* short articles may be one list */ }
  }
  for (const a of SUPPORT_ARTICLES) {
    for (const r of a.related || []) if (!slugs.has(r)) errors.push(`${a.slug}: related article "${r}" does not exist`);
  }
  for (const c of SUPPORT_CATEGORIES) {
    if (!SUPPORT_ARTICLES.some((a) => a.category === c.id)) errors.push(`category ${c.id} has no articles`);
  }
  if (errors.length) throw new Error(`[support] invalid content:\n  ${errors.join('\n  ')}`);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function inline(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/|mailto:)[^)\s]*)\)/g, (m, label, href) => {
      const external = /^https?:\/\//.test(href) && !href.startsWith(ORIGIN);
      return `<a href="${href}"${external ? ' rel="noopener"' : ''}>${label}</a>`;
    });
}

function renderBlocks(blocks) {
  return blocks.map((block) => {
    if (block.h) return `<h2>${inline(block.h)}</h2>`;
    if (block.p) return block.p.map((text) => `<p>${inline(text)}</p>`).join('\n');
    if (block.ul) return `<ul>${block.ul.map((i) => `<li>${inline(i)}</li>`).join('')}</ul>`;
    if (block.ol) return `<ol>${block.ol.map((i) => `<li>${inline(i)}</li>`).join('')}</ol>`;
    if (block.note) return `<p class="support-note">${inline(block.note)}</p>`;
    return '';
  }).join('\n        ');
}

const plain = (text) => String(text).replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

export function supportArticleText(article) {
  return article.body.flatMap((b) => b.p || b.ul || b.ol || (b.h ? [b.h] : (b.note ? [b.note] : []))).map(plain).join(' ');
}

const articlePath = (a) => `/support/${a.slug}`;
const categoryOf = (a) => SUPPORT_CATEGORIES.find((c) => c.id === a.category);
const STYLES = ['/css/support.css'];
const SCRIPTS = ['/js/support-search.js'];

function articleCard(a) {
  const cat = categoryOf(a);
  const search = `${a.title} ${a.description} ${cat.name} ${supportArticleText(a)}`.toLowerCase();
  return `<a class="support-card" href="${esc(articlePath(a))}" data-support-item data-search="${esc(search)}">
          <span class="support-card__cat">${esc(cat.name)}</span>
          <span class="support-card__title">${esc(a.title)}</span>
          <span class="support-card__text">${esc(a.description)}</span>
        </a>`;
}

const contactBlock = `<section class="support-contact" aria-labelledby="support-contact-title">
        <h2 id="support-contact-title">Still need help?</h2>
        <p>Tell us what you tried and what you saw. Include the page address, your browser and your device.</p>
        <p class="support-contact__actions"><a class="support-btn" href="/contact">Contact support</a> <a class="support-btn support-btn--ghost" href="mailto:support@glitchrealm.ca">support@glitchrealm.ca</a></p>
        <p class="support-contact__small">Not sure who to write to? Read <a href="/support/contact-the-right-team">Contacting the right team</a>. Service problems are published on the <a href="${STATUS}" rel="noopener">status page</a>.</p>
      </section>`;

// Staff status panel. Always shown. js/support-status.js fills it from the
// staff-controlled document system/status; until that loads, or when no valid
// status has been posted, it shows a neutral grey state rather than "operational".
// Values are filled with textContent.
const STAFF_STATUS_PANEL = `<section class="support-status" aria-labelledby="support-status-title" data-staff-status data-state="unknown">
          <h2 class="support-status__title" id="support-status-title">Service status</h2>
          <div class="support-status__row">
            <span class="support-status__dot" data-status-dot aria-hidden="true"></span>
            <p class="support-status__line"><span class="support-status__label">Staff update</span> <strong data-status-message>Checking service status…</strong></p>
          </div>
          <details class="support-status__details" data-status-details hidden>
            <summary>More details</summary>
            <p data-status-description></p>
          </details>
          <p class="support-status__meta"><span data-status-updated-wrap hidden>Updated <time data-status-updated></time>. </span>Automated uptime is published on the <a href="${STATUS}" rel="noopener">status page</a>.</p>
        </section>`;

export function renderSupportIndex() {
  const url = `${ORIGIN}/support`;
  const featured = SUPPORT_ARTICLES.filter((a) => a.featured);
  const sections = SUPPORT_CATEGORIES.map((c) => {
    const items = SUPPORT_ARTICLES.filter((a) => a.category === c.id);
    return `<section class="support-section" id="${c.id}" aria-labelledby="h-${c.id}" data-support-section>
        <h2 id="h-${c.id}">${esc(c.name)}</h2>
        <p class="support-section__blurb">${esc(c.blurb)}</p>
        <div class="support-grid">
        ${items.map(articleCard).join('\n        ')}
        </div>
      </section>`;
  }).join('\n      ');

  const nav = SUPPORT_CATEGORIES.map((c) => `<li><a href="#${c.id}">${esc(c.name)}</a></li>`).join('');

  const body = `<main class="main" id="main-content">
    <section class="games-hero support-hero">
      <div class="container">
        <nav class="editorial-breadcrumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li aria-current="page">Support Center</li></ol></nav>
        <h1 class="page-title">Support Center</h1>
        <p class="page-subtitle">Answers for playing, submitting and sharing games on GlitchRealm.</p>
        <form class="support-search" role="search" data-support-search onsubmit="return false">
          <label for="support-q" class="support-search__label">Search help articles</label>
          <input id="support-q" type="search" class="support-search__input" placeholder="Try &ldquo;game will not load&rdquo; or &ldquo;submit&rdquo;" autocomplete="off" data-support-input>
          <p class="support-search__status" role="status" aria-live="polite" data-support-status></p>
        </form>
      </div>
    </section>

    <div class="policy-container support-status-row">
      ${STAFF_STATUS_PANEL}
    </div>

    <div class="policy-container support-layout">
      <nav class="support-nav" aria-label="Support categories"><ul>${nav}</ul></nav>
      <div class="support-main">
        <section class="support-section" aria-labelledby="h-popular" data-support-section>
          <h2 id="h-popular">Popular answers</h2>
          <div class="support-grid">
          ${featured.map(articleCard).join('\n          ')}
          </div>
        </section>
        ${sections}
        <p class="support-empty" data-support-empty hidden>No articles match that search. Try fewer words, or <a href="/contact">contact support</a>.</p>
        ${contactBlock}
      </div>
    </div>
  </main>`;

  const nodes = [
    breadcrumbNode([{ name: 'Home', url: `${ORIGIN}/` }, { name: 'Support Center', url }]),
    {
      '@type': 'CollectionPage',
      '@id': `${url}#webpage`,
      url,
      name: 'GlitchRealm Support Center',
      inLanguage: 'en',
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: SUPPORT_ARTICLES.length,
        itemListElement: SUPPORT_ARTICLES.map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: `${ORIGIN}${articlePath(a)}`, name: a.title })),
      },
    },
  ];

  return documentShell({
    title: 'Support Center - GlitchRealm Help & Troubleshooting',
    description: 'Help for playing GlitchRealm games, fixing loading problems, submitting a game, using the community, accounts, donations and privacy.',
    url,
    nodes,
    body,
    styles: STYLES,
    scripts: [...SCRIPTS, '/js/support-status.js'],
  });
}

export function renderSupportArticle(article) {
  const url = `${ORIGIN}${articlePath(article)}`;
  const cat = categoryOf(article);
  const related = (article.related || []).map((slug) => SUPPORT_ARTICLES.find((a) => a.slug === slug)).filter(Boolean);
  const body = `<main class="main" id="main-content">
    <section class="games-hero support-hero support-hero--article">
      <div class="container">
        <nav class="editorial-breadcrumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/support">Support Center</a></li><li><a href="/support#${cat.id}">${esc(cat.name)}</a></li><li aria-current="page">${esc(article.title)}</li></ol></nav>
        <h1 class="page-title">${esc(article.title)}</h1>
        <p class="page-subtitle">${esc(article.description)}</p>
        <p class="editorial-meta">Last reviewed <time datetime="${SUPPORT_REVIEWED}">${esc(formatDate(SUPPORT_REVIEWED))}</time></p>
      </div>
    </section>
    <div class="policy-container support-article">
      <article class="policy-section editorial-body support-body">
        ${renderBlocks(article.body)}
      </article>
      ${related.length ? `<section class="support-related" aria-labelledby="related-title">
        <h2 id="related-title">Related articles</h2>
        <div class="support-grid">
        ${related.map(articleCard).join('\n        ')}
        </div>
      </section>` : ''}
      ${contactBlock}
      <p><a class="card-details-link" href="/support">← All support articles</a></p>
    </div>
  </main>`;

  const nodes = [
    breadcrumbNode([
      { name: 'Home', url: `${ORIGIN}/` },
      { name: 'Support Center', url: `${ORIGIN}/support` },
      { name: article.title, url },
    ]),
    {
      '@type': 'TechArticle',
      '@id': `${url}#article`,
      headline: article.title,
      description: article.description,
      url,
      dateModified: SUPPORT_REVIEWED,
      inLanguage: 'en',
      articleSection: cat.name,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      publisher: { '@id': `${ORIGIN}/#organization` },
    },
  ];

  return documentShell({
    title: `${article.title} | GlitchRealm Support`,
    description: article.description,
    url,
    ogType: 'article',
    nodes,
    body,
    styles: STYLES,
    scripts: [],
  });
}

export function supportSitemapPages() {
  return SUPPORT_ARTICLES.map((a) => ({
    url: `${ORIGIN}${articlePath(a)}`,
    title: a.title,
    description: a.description,
    lastmod: SUPPORT_REVIEWED,
    changefreq: 'monthly',
    priority: '0.5',
  }));
}
