'use client';

import { createContext, useContext } from 'react';
import { forgetLive } from '@/lib/live';

const ReadOnly = createContext(false);

/** Marks everything inside as an admin's read-only view: write controls show a note instead. */
export function ReadOnlyView({ children }: { children: React.ReactNode }) {
  return <ReadOnly.Provider value>{children}</ReadOnly.Provider>;
}

export const useReadOnlyView = () => useContext(ReadOnly);

/** Entering, leaving or switching an admin view drops this tab's stream and live messages, as signing out does. */
export function ViewAsForm({ action, className, children }: { action: () => Promise<void>; className?: string; children: React.ReactNode }) {
  return (
    <form action={action} onSubmit={forgetLive} className={className}>
      {children}
    </form>
  );
}
