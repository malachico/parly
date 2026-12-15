'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { hub } from '../hub';
import { attempt, field } from './helpers';

const back = '/account/computers';
const path = (id: string) => `/clients/${encodeURIComponent(id)}`;

/** Renames a computer; the hub trims and checks the label (1-40 characters). */
export async function renameClient(id: string, form: FormData) {
  await attempt(back, () => hub(path(id), { method: 'PATCH', body: { label: field(form, 'label') } }));
  revalidatePath(back);
  redirect(back);
}

/** Removes a computer, and archives the agents on it when asked. */
export async function removeClient(id: string, archiveAgents: boolean) {
  await attempt(back, () => hub(`${path(id)}${archiveAgents ? '?archiveAgents=1' : ''}`, { method: 'DELETE' }));
  revalidatePath(back);
  redirect(back);
}
