import type { NostrEvent } from '@nostrify/nostrify';
import { Globe, Loader2, Lock } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { type DecryptedEntry, useDecryptedEntry } from '@/hooks/useDecryptedEntry';
import { CHOOSE } from '@/lib/dayCopy';
import { type DayChange, mayShowPublic } from '@/lib/dayOutbox';
import { isEncryptedEntry } from '@/lib/privacyUtils';

/** What the person wants the day to be. */
export type VersionChoice =
  | { action: 'save'; version: NostrEvent; asPrivate: boolean }
  | { action: 'delete' };

interface ChooseVersionProps {
  /** Our change that was stopped. */
  stopped: DayChange;
  /** The day as the other device left it; null when it was deleted. */
  latest: NostrEvent | null;
  busy: boolean;
  onChoose: (choice: VersionChoice) => void;
}

function Version({ title, entry }: { title: string; entry: DecryptedEntry }) {
  const { content, isEncrypted, isDecrypting, decryptError } = entry;
  const Icon = isEncrypted ? Lock : Globe;
  return (
    <section aria-label={title} className="space-y-2 rounded-lg border border-border/60 bg-muted/40 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Icon className="h-3 w-3" />
          {isEncrypted ? 'Private' : 'Public'}
        </span>
      </div>
      {isDecrypting ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Decrypting…
        </p>
      ) : decryptError ? (
        <p className="text-sm italic text-muted-foreground">
          🔒 Encrypted entry — your current signer can't decrypt it.
        </p>
      ) : (
        <p className="select-text whitespace-pre-wrap break-words text-base text-foreground">{content}</p>
      )}
    </section>
  );
}

/**
 * The way out when another device changed a day whose save or deletion was
 * still being sent from here. Every button makes a new save or deletion, dated
 * after both: other devices may already show ours, so leaving things as they
 * are wouldn't settle it.
 */
export function ChooseVersion({ stopped, latest, busy, onChoose }: ChooseVersionProps) {
  const mine = stopped.kind === 'deletion' ? null : stopped.event;
  const latestEntry = useDecryptedEntry(latest);
  const mineEntry = useDecryptedEntry(mine);
  // Nothing is replaced before the person could read it.
  const isReading = latestEntry.isDecrypting || mineEntry.isDecrypting;
  // Keep the day private if that's what the person was doing when it stopped.
  const asPrivate = stopped.kind === 'private';
  const isPublic = mayShowPublic(stopped, latest);
  const save = (version: NostrEvent) => () => onChoose({ action: 'save', version, asPrivate });
  const remove = () => onChoose({ action: 'delete' });

  const buttons: { label: string; onClick: () => void }[] = [];
  let text: string;
  if (!mine) {
    text = isPublic ? `${CHOOSE.deletion} ${CHOOSE.publicVersion}` : CHOOSE.deletion;
    buttons.push({ label: 'Delete this day', onClick: remove });
    if (latest) buttons.push({ label: 'Keep latest version', onClick: save(latest) });
  } else if (!latest) {
    text =
      asPrivate && isPublic ? `${CHOOSE.deletedElsewhere} ${CHOOSE.olderPublic}` : CHOOSE.deletedElsewhere;
    buttons.push(
      { label: asPrivate ? 'Save mine, as private' : 'Save my version', onClick: save(mine) },
      { label: 'Leave it deleted', onClick: remove }
    );
  } else {
    text = asPrivate && isPublic ? CHOOSE.private : CHOOSE.save;
    const mineLabel = isEncryptedEntry(latest) ? 'Use my version (public)' : 'Use my version';
    buttons.push(
      { label: asPrivate ? 'Keep latest, as private' : 'Keep latest version', onClick: save(latest) },
      { label: asPrivate ? 'Use mine, as private' : mineLabel, onClick: save(mine) }
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-foreground">{text}</p>
      {latest && <Version title={CHOOSE.latest} entry={latestEntry} />}
      {mine && <Version title={CHOOSE.mine} entry={mineEntry} />}
      <div className="flex flex-col gap-3 sm:flex-row">
        {buttons.map(({ label, onClick }) => (
          <Button key={label} variant="outline" className="min-h-11" disabled={busy || isReading} onClick={onClick}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
