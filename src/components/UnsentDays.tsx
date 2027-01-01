import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useDayRecords } from '@/hooks/useDayRecords';
import { type Notice, stillSendingNotice, stoppedNotice } from '@/lib/dayCopy';
import { stoppedChange } from '@/lib/dayOutbox';

interface UnsentDaysProps {
  /** Open a day; it may be one the calendar doesn't list. */
  onOpenDay: (dateString: string) => void;
}

const Line = ({ lead, text }: Notice) => (
  <p className="text-sm text-muted-foreground">
    <span className="font-medium text-foreground">{lead}</span> {text}
  </p>
);

/** Quiet lines about days that are still being sent or need a choice. Dates only, never text. */
export function UnsentDays({ onOpenDay }: UnsentDaysProps) {
  const { user } = useCurrentUser();
  const records = useDayRecords(user?.pubkey);
  const sending = stillSendingNotice(records);
  const stopped = records.flatMap((record) => {
    const change = stoppedChange(record);
    return change ? [{ dateString: record.dateString, ...stoppedNotice(record.dateString, change) }] : [];
  });

  return (
    // Always there, so that screen readers announce a line when it appears.
    <div role="status" className="w-full max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
      {(sending || stopped.length > 0) && (
        <div className="mt-12 space-y-3">
          {stopped.map(({ dateString, button, ...notice }) => (
            <div key={dateString} className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Line {...notice} />
              <Button variant="outline" size="sm" className="min-h-11" onClick={() => onOpenDay(dateString)}>
                {button}
              </Button>
            </div>
          ))}
          {sending && <Line {...sending} />}
        </div>
      )}
    </div>
  );
}
