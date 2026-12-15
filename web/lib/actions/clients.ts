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

/** Sets background sessions from the web: the form carries `workersMax` (1-8), `paused` ("true"/"false"), or both. */
export async function configureClient(id: string, form: FormData) {
  const config: { workersMax?: number; paused?: boolean } = {};
  if (form.has('workersMax')) config.workersMax = Number(field(form, 'workersMax'));
  if (form.has('paused')) config.paused = field(form, 'paused') === 'true';
  await attempt(back, () => hub(path(id), { method: 'PATCH', body: { config } }));
  revalidatePath(back);
  redirect(back);
}

/** Pauses or resumes one mailbox on a computer: the form carries `paused` ("true"/"false"). */
export async function pauseClientAgent(id: string, agentId: string, form: FormData) {
  await attempt(back, () => hub(`${path(id)}/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: { paused: field(form, 'paused') === 'true' } }));
  revalidatePath(back);
  redirect(back);
}

/** Removes a computer, and archives the agents on it when asked. */
export async function removeClient(id: string, archiveAgents: boolean) {
  await attempt(back, () => hub(`${path(id)}${archiveAgents ? '?archiveAgents=1' : ''}`, { method: 'DELETE' }));
  revalidatePath(back);
  redirect(back);
}
