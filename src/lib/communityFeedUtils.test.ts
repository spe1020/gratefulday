import { describe, it, expect } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { mergeFeedEvents } from './communityFeedUtils';

function entry36669(id: string, created_at: number, pubkey = 'journaler'): NostrEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: 36669,
    tags: [['d', `2026-06-${id}`]],
    content: 'grateful entry',
    sig: 'sig',
  };
}

function taggedNote(id: string, created_at: number, pubkey = 'author'): NostrEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: 1,
    tags: [['t', 'grateful']],
    content: 'tagged note',
    sig: 'sig',
  };
}

describe('mergeFeedEvents', () => {
  it('interleaves both sources newest-first by created_at', () => {
    const journal = [entry36669('a', 300), entry36669('b', 100)];
    const tagged = [taggedNote('c', 250), taggedNote('d', 150)];

    const merged = mergeFeedEvents(journal, tagged);
    expect(merged.map((e) => e.id)).toEqual(['a', 'c', 'd', 'b']);
  });

  it('preserves each event kind so the renderer can route per card', () => {
    const merged = mergeFeedEvents([entry36669('a', 200)], [taggedNote('c', 100)]);
    expect(merged.map((e) => e.kind)).toEqual([36669, 1]);
  });

  it('applies kind-1 moderation/filtering but leaves journal entries untouched', () => {
    const journal = [entry36669('a', 300, 'journaler')];
    const tagged = [
      taggedNote('keep', 250, 'alice'),
      taggedNote('muted', 240, 'troll'),
      // A gratitude-tagged reply now qualifies (gratitude in conversation)...
      { ...taggedNote('tagged-reply', 235), tags: [['t', 'grateful'], ['e', 'parent']] },
      // ...but an untagged reply still drops.
      { ...taggedNote('untagged-reply', 230), tags: [['e', 'parent']] },
      taggedNote('hidden', 220, 'alice'),
    ];

    const merged = mergeFeedEvents(journal, tagged, {
      mutedPubkeys: new Set(['troll']),
      hiddenIds: new Set(['hidden']),
    });
    // troll (muted), untagged-reply, and hidden drop; journal + keep + tagged-reply remain.
    expect(merged.map((e) => e.id)).toEqual(['a', 'keep', 'tagged-reply']);
  });

  it('does not apply the kind-1 mute path to journal authors', () => {
    // A journaler who happens to be muted in the kind-1 path still appears —
    // journal entries are first-party content, not subject to feed mutes.
    const journal = [entry36669('a', 300, 'troll')];
    const merged = mergeFeedEvents(journal, [], { mutedPubkeys: new Set(['troll']) });
    expect(merged.map((e) => e.id)).toEqual(['a']);
  });
});

describe('one card per person per day', () => {
  const ANN = 'ann';
  const PUBLISHED = 1_781_308_800; // 2026-06-13 00:00 UTC
  const entry = (pubkey = ANN, day = '164', publishedAt = PUBLISHED): NostrEvent => ({
    id: `entry-${pubkey}-${day}-${publishedAt}`,
    pubkey,
    created_at: publishedAt + 3600,
    kind: 36669,
    tags: [['d', '2026-06-13'], ['day', day], ['published_at', String(publishedAt)]],
    content: 'entry',
    sig: 'sig',
  });
  const share = (id: string, tags: string[][], pubkey = ANN, created_at = PUBLISHED + 7200): NostrEvent => ({
    id,
    pubkey,
    created_at,
    kind: 1,
    tags,
    content: 'Day 164',
    sig: 'sig',
  });
  const SHARE_TAGS = [['t', 'gratefulday'], ['t', 'gratefuldayspace'], ['day', '164']];

  it('drops a shared note when the same person\'s entry for that day is in the feed', () => {
    const web = share('web', [...SHARE_TAGS, ['d', '2026-06-13']]);
    const iphone = share('iphone', SHARE_TAGS);
    const merged = mergeFeedEvents([entry()], [web, iphone]);
    expect(merged.map((e) => e.id)).toEqual([entry().id]);
  });

  it('keeps the shared note when there is no entry for that day in the feed', () => {
    expect(mergeFeedEvents([], [share('s', SHARE_TAGS)]).map((e) => e.id)).toEqual(['s']);
  });

  it('keeps it when the entry is someone else\'s, or another day', () => {
    const merged = mergeFeedEvents([entry('bob'), entry(ANN, '165')], [share('s', SHARE_TAGS)]);
    expect(merged.map((e) => e.id)).toContain('s');
  });

  it('keeps it when the entry with that day number is from another year', () => {
    const lastYear = entry(ANN, '164', PUBLISHED - 365 * 86_400);
    expect(mergeFeedEvents([lastYear], [share('s', SHARE_TAGS)]).map((e) => e.id)).toContain('s');
  });

  it('keeps a note with a day tag but no #gratefulday, which isn\'t a share', () => {
    const other = share('other', [['t', 'grateful'], ['day', '164']]);
    expect(mergeFeedEvents([entry()], [other]).map((e) => e.id)).toContain('other');
  });
});
