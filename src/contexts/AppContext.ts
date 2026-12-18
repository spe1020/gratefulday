import { createContext } from "react";
import type { RequiredAnswers } from "@/lib/relayQuery";

export type Theme = "dark" | "light" | "system";

export interface RelayMetadata {
  /** List of relays with read/write permissions */
  relays: { url: string; read: boolean; write: boolean }[];
  /**
   * Relays that are also sent deletions, and nothing else. Only the app's
   * default list has any: a person's own list is used exactly as it is.
   */
  deletionRelays?: string[];
  /**
   * What every strict read (`queryForWrite`) needs on top of a majority.
   * Only the app's default list has it.
   */
  requiredAnswers?: RequiredAnswers;
  /** Unix timestamp of when the relay list was last updated */
  updatedAt: number;
}

export type WalletApp = 'alby' | 'breez' | 'zeus' | 'phoenix' | 'wallet-of-satoshi' | 'none';

/** Per-tradition weight from 0 to 100 controlling daily teaching selection */
export type TeachingPreferences = Record<string, number>;

export interface AppConfig {
  /** Current theme */
  theme: Theme;
  /** NIP-65 relay list metadata */
  relayMetadata: RelayMetadata;
  /** Default Lightning wallet app for opening invoices */
  defaultWalletApp: WalletApp;
  /** Teaching tradition weights (0–100) for weighted daily selection */
  teachingPreferences: TeachingPreferences;
}

export interface AppContextType {
  /** Current application configuration */
  config: AppConfig;
  /** Update configuration using a callback that receives current config and returns new config */
  updateConfig: (updater: (currentConfig: Partial<AppConfig>) => Partial<AppConfig>) => void;
}

export const AppContext = createContext<AppContextType | undefined>(undefined);
