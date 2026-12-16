import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Shown when community entries couldn't be loaded, or couldn't be checked for
 * deletions, so a failure never reads as "nobody has written anything".
 */
export function CommunityLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="max-w-sm mx-auto space-y-4 py-12 px-4 text-center">
      <p className="font-medium">Couldn't load the community feed</p>
      <p className="text-sm text-muted-foreground">There was a problem reaching the relays.</p>
      <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
        <RefreshCw className="h-4 w-4" />
        Try again
      </Button>
    </div>
  );
}
