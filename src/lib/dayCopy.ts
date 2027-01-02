/**
 * Everything the website says about a day that not enough relays have yet, or
 * that another device changed. Wording by Prep, in the workspace file
 * PLANS/GRATEFUL_DAY_WEB_STILL_SENDING_COPY_2027_01_01.md.
 *
 * DRAFT: Seth approves the wording before this goes live.
 */

import type { SendStatus } from '@/hooks/useDayPublish';
import {
  type ChangeKind,
  type DayChange,
  type DayRecord,
  changeToSend,
  isDayRecordStored,
  mayShowPublic,
  stoppedChange,
} from '@/lib/dayOutbox';

interface Message {
  title: string;
  description: string;
}

/** "January 1", with the year when it isn't this one. */
export function dayName(dateString: string): string {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: year === new Date().getFullYear() ? undefined : 'numeric',
  });
}

/** Right after a save or deletion that isn't confirmed. */
export function notConfirmedMessage(
  status: Exclude<SendStatus, 'confirmed'>,
  kind: ChangeKind,
  wasPublic: boolean
): Message {
  if (status === 'unknown') {
    const title = 'Not confirmed yet';
    if (kind === 'deletion') {
      return {
        title,
        description: wasPublic
          ? "We sent the deletion request, but no relay has confirmed it yet, so the public version may still be visible. We'll keep trying."
          : "We sent the deletion request, but no relay has confirmed it yet. We'll keep trying.",
      };
    }
    return {
      title,
      description: wasPublic
        ? "We sent this change, but no relay has confirmed it yet, so the older public version may still be visible. We'll keep trying."
        : "We sent your reflection, but no relay has confirmed it yet. We'll keep trying.",
    };
  }
  if (kind === 'deletion') {
    return {
      title: 'Deletion requested, still sending',
      description: wasPublic
        ? "Only one relay has this request so far, so the public version may still be visible. We'll keep trying."
        : "Only one relay has this request so far. We'll keep trying.",
    };
  }
  if (!wasPublic) {
    return {
      title: 'Saved, still sending',
      description: "Only one relay has this so far. We'll keep trying to send it to more.",
    };
  }
  return kind === 'private'
    ? {
        title: 'Saved as private, still sending',
        description:
          "Only one relay has this change so far, so the older public version may still be visible. We'll keep trying.",
      }
    : {
        title: 'Saved, still sending',
        description: "Only one relay has this so far, so others may still see the older version. We'll keep trying.",
      };
}

export const NOT_SHARED_YET: Message = {
  title: 'Not confirmed yet',
  description:
    "We haven't shared this, because no relay has confirmed your reflection yet. We'll keep trying to save it. To share it, press Share to Nostr again in a few minutes.",
};

const ADD_RELAY = 'one in another Nostr app, then reload this page.';
export const NO_RELAY_TO_SAVE: Message = {
  title: 'No relay to save to',
  description: `Nothing was saved. Your Nostr relay list has no relay you can write to. Copy your notes, add ${ADD_RELAY}`,
};
export const NO_RELAY_TO_DELETE: Message = {
  title: 'No relay to send to',
  description: `Nothing was deleted. Your Nostr relay list has no relay you can write to. Add ${ADD_RELAY}`,
};

export interface Notice {
  /** In bold. */
  lead: string;
  text: string;
}

/** What is waiting, for the home page. */
function waitingChanges(records: DayRecord[]) {
  return records.flatMap((record) => {
    const change = stoppedChange(record) ? undefined : changeToSend(record);
    return change ? [{ record, change }] : [];
  });
}

/** One line for all days that are still being sent, or null. */
export function stillSendingNotice(records: DayRecord[]): Notice | null {
  const waiting = waitingChanges(records);
  if (waiting.length === 0) return null;
  const one = waiting.length === 1;
  const unconfirmed = waiting.filter(({ change }) => change.accepted.length === 0).length;
  const name = one ? dayName(waiting[0].record.dateString) : `${waiting.length} days`;

  const parts: string[] = [];
  const noneConfirmed = unconfirmed === waiting.length;
  if (noneConfirmed) parts.push(`We're still sending ${one ? 'it' : 'them'}.`);
  else if (unconfirmed > 0) parts.push(`${unconfirmed} of them ${unconfirmed === 1 ? "isn't" : "aren't"} confirmed yet.`);
  parts.push(
    waiting.every(({ record }) => isDayRecordStored(record))
      ? "Keep this page open, or come back in this browser and we'll continue."
      : 'Keep this page open until this message goes away.'
  );
  if (waiting.some(({ change }) => change.mayBePublic)) {
    parts.push(one ? 'An older public version may still be visible.' : 'Older public versions may still be visible.');
  }
  return {
    lead: noneConfirmed
      ? `${name} ${one ? "isn't" : "aren't"} confirmed yet.`
      : `${name} ${one ? 'is' : 'are'} still being sent.`,
    text: parts.join(' '),
  };
}

export const isDeletedElsewhere = ({ other }: DayChange) => other?.kind === 5;

/** The line for a day another device changed. */
export function stoppedNotice(dateString: string, change: DayChange): Notice & { button: string } {
  const deleted = isDeletedElsewhere(change);
  const isPublic = mayShowPublic(change);
  const text = {
    public: deleted
      ? 'We stopped sending your version.'
      : 'We stopped sending your version so you can choose which one to keep.',
    private: deleted
      ? 'We stopped sending your private version. An older public version may still be visible.'
      : 'We stopped sending your private version, so a public version may still be visible.',
    deletion: isPublic ? 'We stopped the deletion, so a public version may still be visible.' : 'We stopped the deletion.',
  };
  // A private save needs no warning when nothing public may be left.
  const saved = change.kind === 'private' && !isPublic ? 'public' : change.kind;
  return {
    lead: `${dayName(dateString)} ${deleted ? 'was deleted' : 'changed'} on another device.`,
    text: text[saved],
    button: change.kind === 'deletion' ? 'Review' : 'Choose a version',
  };
}

export const CHOOSE = {
  latest: 'Latest version',
  mine: 'Your version, kept in this browser',
  save: 'Choose which version to keep. The other one will be replaced.',
  private:
    'Choose which version to keep. It will be saved as private. A public version may still be visible until then, and some relays may keep a copy.',
  deletion: 'You deleted this day, but it was changed on another device.',
  publicVersion: 'A public version may still be visible.',
  deletedElsewhere:
    'This day was deleted on another device. You can save your version again or leave the day deleted.',
  olderPublic: 'An older public version may still be visible.',
};

/** Before logging out while something is being sent, or null. */
export function logOutNotice(records: DayRecord[]): string | null {
  const waiting = waitingChanges(records);
  if (waiting.length === 0) return null;
  const one = waiting.length === 1;
  const parts = [`${one ? '1 day is' : `${waiting.length} days are`} still being sent.`];
  parts.push(
    waiting.every(({ record }) => isDayRecordStored(record))
      ? 'Sending stops when you log out, and continues when you log back in on this browser.'
      : "If you log out now, sending stops and won't continue."
  );
  if (waiting.some(({ change }) => change.mayBePublic)) {
    parts.push(one ? 'An older public version may still be visible.' : 'Older public versions may still be visible.');
  }
  return parts.join(' ');
}
