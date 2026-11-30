/**
 * True when the calling module is the script Node was started with.
 *
 * Compares real paths, so the check holds when the path has spaces
 * (import.meta.url is percent-encoded) or goes through a symlink
 * (import.meta.url is the resolved path). A guard that silently fails would
 * make a check script exit 0 with no output, which reads as a pass.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isMain(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(entry);
  } catch {
    return false;
  }
}
