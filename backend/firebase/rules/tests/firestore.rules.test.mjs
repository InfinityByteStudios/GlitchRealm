/**
 * Firestore rules tests for the `game_submissions` catalog.
 *
 * Run against the local emulator (see `npm run test:rules`):
 *   firebase emulators:exec --only firestore "node --test backend/firebase/rules/tests/firestore.rules.test.mjs"
 *
 * Covers: anonymous visibility by status, anonymous writes, owner and admin
 * permissions on catalog fields, the tag / age-rating / artwork validators and
 * the public queries the site runs (catalog, featured row, tag filter).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const here = path.dirname(fileURLToPath(import.meta.url));
const RULES_FILE = path.resolve(here, '..', 'firestore.rules');

const OWNER = 'owner-uid';
const OTHER = 'other-uid';
const ADMIN = 'admin-uid';

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-glitchrealm-rules',
    firestore: { rules: readFileSync(RULES_FILE, 'utf8') },
  });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
});

/** A valid game document. Overrides replace individual fields. */
function game(overrides = {}) {
  return {
    title: 'Test Game',
    description: 'A short description',
    ownerId: OWNER,
    ownerUsername: 'creator',
    playUrl: 'https://example.com/play',
    status: 'published',
    createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
    updatedAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
    ...overrides,
  };
}

/** Seeds documents bypassing the rules. */
async function seed(docs) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [id, data] of Object.entries(docs)) {
      await setDoc(doc(db, 'game_submissions', id), data);
    }
  });
}

const anon = () => env.unauthenticatedContext().firestore();
const asOwner = () => env.authenticatedContext(OWNER).firestore();
const asOther = () => env.authenticatedContext(OTHER).firestore();
const asAdmin = () => env.authenticatedContext(ADMIN, { admin: true }).firestore();

const ref = (db, id) => doc(db, 'game_submissions', id);

describe('community authorization', () => {
  const post = (overrides = {}) => ({
    title: 'Example post', body: 'Example text', userId: OWNER, status: 'published',
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(), likesCount: 0, commentsCount: 0,
    ...overrides,
  });

  it('binds authorship and hides draft comments', async () => {
    const owner = asOwner();
    const ownerPost = doc(owner, 'community_posts/draft');
    const comment = (db) => doc(db, 'community_posts/draft/comments/example');
    await assertSucceeds(setDoc(ownerPost, post({ status: 'draft' })));
    await assertFails(setDoc(doc(asOther(), 'community_posts/example'), post()));
    await assertFails(updateDoc(ownerPost, { userId: OTHER }));
    await assertSucceeds(setDoc(comment(owner), { userId: OWNER, body: 'Reply', createdAt: Timestamp.now() }));
    await assertFails(getDoc(comment(anon())));
    await assertFails(getDoc(comment(asOther())));
    await assertSucceeds(getDoc(comment(owner)));
  });

  it('allows a vote only when the vote and its count change together', async () => {
    await assertSucceeds(setDoc(doc(asOwner(), 'community_posts/voting'), post()));
    const voter = asOther();
    const parent = doc(voter, 'community_posts/voting');
    const vote = doc(voter, 'community_posts/voting/likes', OTHER);
    const value = { userId: OTHER, createdAt: Timestamp.now() };
    await assertFails(setDoc(vote, value));
    await assertFails(updateDoc(parent, { likesCount: 1 }));
    const up = writeBatch(voter);
    up.set(vote, value);
    up.update(parent, { likesCount: 1 });
    await assertSucceeds(up.commit());
    const down = writeBatch(voter);
    down.delete(vote);
    down.update(parent, { likesCount: 0 });
    await assertSucceeds(down.commit());
  });

  it('reserves notifications for server-side writes', async () => {
    const data = { userId: OWNER, title: 'Update', message: 'Status changed', read: false };
    await assertFails(setDoc(doc(asOther(), 'notifications/example'), data));
    await assertFails(setDoc(doc(asAdmin(), 'notifications/example'), data));
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'notifications/example'), data);
    });
    await assertSucceeds(getDoc(doc(asOwner(), 'notifications/example')));
  });

  it('requires moderator review for changes to published play URLs', async () => {
    await seed({ released: game() });
    const playUrl = 'https://example.org/updated';
    await assertFails(updateDoc(ref(asOwner(), 'released'), { playUrl }));
    await assertSucceeds(updateDoc(ref(asAdmin(), 'released'), { playUrl }));
  });

  it('keeps contact and moderation fields separate when publishing', async () => {
    await seed({ pending: game({ status: 'draft' }) });
    const pending = ref(asAdmin(), 'pending');
    await assertFails(updateDoc(pending, { status: 'published', internalNotes: 'private memo' }));
    await assertFails(updateDoc(pending, { status: 'published', ownerUsername: 'account@example.org' }));
    await assertSucceeds(updateDoc(pending, { status: 'published', developerEmail: 'studio@example.org' }));
  });
});

describe('anonymous reads', () => {
  beforeEach(async () => {
    await seed({
      pub: game({ featured: true, featuredAt: Timestamp.now(), tags: ['puzzle'] }),
      delisted: game({ status: 'delisted', delistedAt: Timestamp.now(), delistReason: 'internal note' }),
      draft: game({ status: 'draft' }),
      legacy: game({ status: 'Published' }),
    });
  });

  it('allows reading a published game', async () => {
    await assertSucceeds(getDoc(ref(anon(), 'pub')));
  });

  it('denies reading a delisted game', async () => {
    await assertFails(getDoc(ref(anon(), 'delisted')));
  });

  it('denies reading a draft game', async () => {
    await assertFails(getDoc(ref(anon(), 'draft')));
  });

  it('treats an unknown status as hidden', async () => {
    await assertFails(getDoc(ref(anon(), 'legacy')));
  });

  it('denies an unfiltered collection listing', async () => {
    await assertFails(getDocs(collection(anon(), 'game_submissions')));
  });

  it('allows the catalog query (status == published)', async () => {
    const q = query(collection(anon(), 'game_submissions'), where('status', '==', 'published'));
    await assertSucceeds(getDocs(q));
  });

  it('denies the old status IN query that also matched "Published"', async () => {
    const q = query(collection(anon(), 'game_submissions'), where('status', 'in', ['published', 'Published']));
    await assertFails(getDocs(q));
  });

  it('allows the featured row query (published + featured, newest featuredAt first)', async () => {
    const q = query(
      collection(anon(), 'game_submissions'),
      where('status', '==', 'published'),
      where('featured', '==', true),
      orderBy('featuredAt', 'desc'),
    );
    await assertSucceeds(getDocs(q));
  });

  it('allows the tag filter query (status == published + array-contains)', async () => {
    const q = query(
      collection(anon(), 'game_submissions'),
      where('status', '==', 'published'),
      where('tags', 'array-contains', 'puzzle'),
    );
    await assertSucceeds(getDocs(q));
  });
});

describe('anonymous writes', () => {
  beforeEach(async () => {
    await seed({ pub: game() });
  });

  it('denies creating a game', async () => {
    await assertFails(setDoc(ref(anon(), 'new'), game({ status: 'draft' })));
  });

  it('denies updating a published game', async () => {
    await assertFails(updateDoc(ref(anon(), 'pub'), { title: 'Hacked' }));
  });

  it('denies deleting a published game', async () => {
    await assertFails(deleteDoc(ref(anon(), 'pub')));
  });
});

describe('owner and other signed-in users', () => {
  beforeEach(async () => {
    await seed({
      draft: game({ status: 'draft' }),
      pub: game({ status: 'published' }),
    });
  });

  it('lets the owner read their own draft', async () => {
    await assertSucceeds(getDoc(ref(asOwner(), 'draft')));
  });

  it('denies another signed-in user reading a draft', async () => {
    await assertFails(getDoc(ref(asOther(), 'draft')));
  });

  it('lets the owner edit content fields', async () => {
    await assertSucceeds(updateDoc(ref(asOwner(), 'pub'), {
      description: 'Updated description',
      tags: ['puzzle', 'coding'],
      ageRating: 'E10+',
      updatedAt: Timestamp.now(),
    }));
  });

  it('denies the owner changing status', async () => {
    await assertFails(updateDoc(ref(asOwner(), 'pub'), { status: 'draft' }));
  });

  it('denies the owner setting featured', async () => {
    await assertFails(updateDoc(ref(asOwner(), 'pub'), { featured: true, featuredAt: Timestamp.now() }));
  });

  it('denies the owner writing delist metadata', async () => {
    await assertFails(updateDoc(ref(asOwner(), 'pub'), { delistReason: 'self-serving' }));
  });

  it('denies the owner creating a game already marked featured', async () => {
    await assertFails(setDoc(ref(asOwner(), 'new-featured'), game({ status: 'draft', featured: true })));
  });

  it('allows the owner creating a draft with tags and age rating', async () => {
    await assertSucceeds(setDoc(ref(asOwner(), 'new-draft'), game({
      status: 'draft',
      tags: ['puzzle', 'co-op', 'c++'],
      ageRating: 'T',
      createdAt: Timestamp.now(),
    })));
  });
});

describe('admin writes to catalog fields', () => {
  beforeEach(async () => {
    await seed({ pub: game() });
  });

  it('lets an admin feature a published game', async () => {
    await assertSucceeds(updateDoc(ref(asAdmin(), 'pub'), {
      featured: true,
      featuredAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    }));
  });

  it('lets an admin delist a game with metadata', async () => {
    await assertSucceeds(updateDoc(ref(asAdmin(), 'pub'), {
      status: 'delisted',
      delistedAt: Timestamp.now(),
      delistedBy: ADMIN,
      delistReason: 'policy',
    }));
  });

  it('lets an admin set a valid age rating and artwork', async () => {
    await assertSucceeds(updateDoc(ref(asAdmin(), 'pub'), {
      ageRating: 'M',
      thumbnailUrl: '/assets/icons/anonymous.png',
      bannerUrl: 'https://cdn.example.com/banner.webp',
    }));
  });

  it('denies an unknown status value', async () => {
    await assertFails(updateDoc(ref(asAdmin(), 'pub'), { status: 'Published' }));
  });

  it('denies an age rating outside the allowed list', async () => {
    await assertFails(updateDoc(ref(asAdmin(), 'pub'), { ageRating: 'X' }));
  });

  it('denies a non-boolean featured flag', async () => {
    await assertFails(updateDoc(ref(asAdmin(), 'pub'), { featured: 'yes' }));
  });

  it('denies changing ownerId', async () => {
    await assertFails(updateDoc(ref(asAdmin(), 'pub'), { ownerId: 'someone-else' }));
  });
});

describe('tag validation', () => {
  beforeEach(async () => {
    await seed({ pub: game() });
  });

  const tagged = (tags) => updateDoc(ref(asAdmin(), 'pub'), { tags });

  it('accepts up to 10 valid tags', async () => {
    await assertSucceeds(tagged(['aa', 'b2 c', 'd+e', 'f-g', 'hi', 'jk', 'lm', 'no', 'pq', 'rs']));
  });

  it('accepts an empty list', async () => {
    await assertSucceeds(tagged([]));
  });

  it('denies 11 tags', async () => {
    await assertFails(tagged(['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg', 'hh', 'ii', 'jj', 'kk']));
  });

  it('denies uppercase tags', async () => {
    await assertFails(tagged(['Puzzle']));
  });

  it('denies a tag shorter than 2 characters', async () => {
    await assertFails(tagged(['a']));
  });

  it('denies a tag longer than 24 characters', async () => {
    await assertFails(tagged(['a'.repeat(25)]));
  });

  it('denies a tag with disallowed punctuation', async () => {
    await assertFails(tagged(['bad_tag']));
  });

  it('denies a non-list tags value', async () => {
    await assertFails(tagged('puzzle'));
  });
});

describe('artwork URL validation', () => {
  beforeEach(async () => {
    await seed({ pub: game() });
  });

  const art = (value) => updateDoc(ref(asAdmin(), 'pub'), { thumbnailUrl: value });

  it('accepts null (placeholder)', async () => {
    await assertSucceeds(art(null));
  });

  it('accepts an https URL', async () => {
    await assertSucceeds(art('https://cdn.example.com/thumb.png'));
  });

  it('accepts a site path', async () => {
    await assertSucceeds(art('/assets/game%20logos/thumb.webp'));
  });

  it('denies a javascript: URL', async () => {
    await assertFails(art('javascript:alert(1)'));
  });

  it('denies a protocol-relative URL', async () => {
    await assertFails(art('//evil.example.com/x.png'));
  });

  it('denies a plain http URL', async () => {
    await assertFails(art('http://insecure.example.com/x.png'));
  });
});
