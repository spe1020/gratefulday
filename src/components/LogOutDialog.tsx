import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface LogOutDialogProps {
  /** What is still being sent; null when the dialog is closed. */
  notice: string | null;
  onStay: () => void;
  onLogOut: () => void;
}

/** Asks before logging out while something is still being sent. */
export function LogOutDialog({ notice, onStay, onLogOut }: LogOutDialogProps) {
  return (
    <AlertDialog open={notice !== null} onOpenChange={(open) => !open && onStay()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Log out now?</AlertDialogTitle>
          <AlertDialogDescription>{notice}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Stay logged in</AlertDialogCancel>
          <AlertDialogAction onClick={onLogOut}>Log out</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
