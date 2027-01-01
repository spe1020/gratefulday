import { useMemo, useSyncExternalStore } from 'react';
import { type DayRecord, getDayOutboxVersion, getDayRecords, subscribeDayOutbox } from '@/lib/dayOutbox';

/** This account's days with a change that isn't settled, kept up to date. */
export function useDayRecords(pubkey: string | undefined): DayRecord[] {
  const version = useSyncExternalStore(subscribeDayOutbox, getDayOutboxVersion);
  return useMemo(
    () => (pubkey ? getDayRecords(pubkey) : []),
    // `version` stands for what is stored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pubkey, version]
  );
}
