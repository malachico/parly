import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import type { Agent } from '../lib/hub-types';
import { RoomSpeaker, readsOtherWorkspaces } from './RoomSpeaker';

assert.equal(readsOtherWorkspaces(['home'], { hostWsId: 'home' }), false, 'only the host');
assert.equal(readsOtherWorkspaces(['other'], { hostWsId: 'home' }), true, 'a workspace other than the host');
assert.equal(readsOtherWorkspaces(['home', 'other'], { hostWsId: 'home' }), true, 'more than one workspace');
assert.equal(readsOtherWorkspaces(['home'], {}), false, 'join, one workspace, host unknown');
assert.equal(readsOtherWorkspaces(['home', 'other'], {}), true, 'join, more than one workspace');
assert.equal(readsOtherWorkspaces(['room', 'home'], { roomWsId: 'room' }), false, 'the room itself is not another workspace');
assert.equal(readsOtherWorkspaces(['room', 'home', 'other'], { roomWsId: 'room' }), true);

const bot = (workspaces: string[]): Agent =>
  ({ id: 'b1', name: 'Claude', description: '', kind: 'mailbox', skills: [], public: false, workspaces, channels: [], lastSeen: '' }) as Agent;
const html = (bots: Agent[]) => renderToStaticMarkup(createElement(RoomSpeaker, { bots }));
assert.match(html([bot(['home', 'other'])]), /Claude is in other workspaces of yours\. It can read them and could bring that into this room\./);
assert.doesNotMatch(html([bot(['home'])]), /other workspaces of yours/);
