import { describe, expect, it } from 'vitest';
import { AppAccounts, pickAccount } from '../src/hub/appAccounts.js';
import { testDb } from './helpers.js';

const gmail = (id: string, label?: string, status = 'ACTIVE') => ({ id, toolkit: 'gmail', status, ...(label ? { label } : {}) });

describe('picking one of several accounts of an app', () => {
  it('uses the only working account when none is named', () => {
    expect(pickAccount([gmail('ca_1'), gmail('ca_2', undefined, 'EXPIRED')], 'gmail')).toEqual({ id: 'ca_1' });
  });

  it('asks which when several work and none is named, listing them with default names', () => {
    expect(pickAccount([gmail('ca_1'), gmail('ca_2')], 'gmail')).toMatchObject({
      error: expect.stringContaining('Several'),
      accounts: [{ id: 'ca_1', label: 'Gmail' }, { id: 'ca_2', label: 'Gmail 2' }],
    });
  });

  it('matches by id or label/email in any case, and only within this app', () => {
    const list = [gmail('ca_1', 'me@work.com'), gmail('ca_2', 'me@home.com'), { id: 'ca_3', toolkit: 'slack', status: 'ACTIVE' }];
    expect(pickAccount(list, 'gmail', 'ME@home.com')).toEqual({ id: 'ca_2' });
    expect(pickAccount(list, 'gmail', 'ca_1')).toEqual({ id: 'ca_1' });
    expect(pickAccount(list, 'gmail', 'ca_3')).toMatchObject({ error: expect.stringContaining('No Gmail account') });
    expect(pickAccount(list, 'notion')).toMatchObject({ error: expect.stringContaining("isn't connected"), accounts: [] });
  });

  it('refuses a label two accounts share instead of picking one', () => {
    const r = pickAccount([gmail('ca_1', 'Work'), gmail('ca_2', 'work')], 'gmail', 'WORK');
    expect(r).toMatchObject({ error: expect.stringContaining('Several'), accounts: [{ id: 'ca_1' }, { id: 'ca_2' }] });
    expect(pickAccount([gmail('ca_1', 'Work'), gmail('ca_2', 'work')], 'gmail', 'ca_2')).toEqual({ id: 'ca_2' });
  });

  it('still finds an account by its email after it is renamed', async () => {
    const store = new AppAccounts(testDb());
    await store.setLabel({ id: 'ca_1', ownerId: 'p1', toolkit: 'gmail', label: 'Work', email: 'alice@gmail.com', labelSource: 'user' });
    const list = [gmail('ca_1'), gmail('ca_2')];
    expect(await store.resolve('p1', list, 'gmail', 'alice@gmail.com')).toEqual({ id: 'ca_1' });
    expect(await store.resolve('p1', list, 'gmail', 'work')).toEqual({ id: 'ca_1' });
    // A label equal to another account's email is ambiguous, not a silent pick.
    await store.setLabel({ id: 'ca_2', ownerId: 'p1', toolkit: 'gmail', label: 'alice@gmail.com', labelSource: 'user' });
    expect(await store.resolve('p1', list, 'gmail', 'alice@gmail.com')).toMatchObject({ error: expect.stringContaining('Several') });
  });

  it("stored labels attach to the owner's accounts only", async () => {
    const store = new AppAccounts(testDb());
    await store.setLabel({ id: 'ca_2', ownerId: 'p1', toolkit: 'gmail', label: 'me@home.com', labelSource: 'profile' });
    await store.setLabel({ id: 'ca_1', ownerId: 'p2', toolkit: 'gmail', label: 'not-yours', labelSource: 'user' });
    expect(await store.resolve('p1', [gmail('ca_1'), gmail('ca_2')], 'gmail', 'me@home.com')).toEqual({ id: 'ca_2' });
    expect(await store.resolve('p1', [gmail('ca_1'), gmail('ca_2')], 'gmail', 'not-yours')).toMatchObject({ error: expect.any(String) });
    await store.remove('ca_2');
    expect(await store.ofOwner('p1')).toEqual([]);
  });
});
