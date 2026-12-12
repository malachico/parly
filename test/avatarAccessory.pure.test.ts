import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { AVATAR_ACCESSORIES, validAvatarSeed } from '../src/registry/registry.js';
import { ACCESSORIES, avatarArt, parseAccessory, randomSeed } from '../web/lib/avatar.js';

it('draws seeds without an accessory exactly as before', () => {
  const seeds = ['abcd1234', 'x_Y-9zQ', 'Zm9vYmFy', 'qqqq'];
  const out = seeds.flatMap((s) => (['bot', 'human'] as const).map((k) => avatarArt(s, k)));
  // sha256 of the same drawings on main before accessories existed.
  expect(createHash('sha256').update(JSON.stringify(out)).digest('hex')).toBe('1ca9f7b5d942f6646b6003ef424bc5531c2b229964a2db72d5c3b9fa7619a03d');
});

it('adds the accessory on top of the same face', () => {
  for (const kind of ['bot', 'human'] as const) {
    const face = avatarArt('a1b2c3d4', kind);
    for (const [acc, { types, colors }] of Object.entries(ACCESSORIES))
      for (const type of types) {
        const art = avatarArt(`a1b2c3d4.${acc}-${type}${colors.length ? `-${colors.at(-1)}` : ''}`, kind);
        expect(art.tint).toBe(face.tint);
        expect(art.shapes.slice(0, face.shapes.length)).toEqual(face.shapes);
        expect(art.shapes.length).toBeGreaterThan(face.shapes.length);
        expect(art.shapes.every((s) => !s.d.includes('NaN'))).toBe(true);
      }
  }
  expect(avatarArt('a1b2c3d4.hat', 'bot')).toEqual(avatarArt('a1b2c3d4.hat-top-ink', 'bot'));
});

it('ignores an unknown accessory', () => {
  const face = avatarArt('a1b2c3d4', 'bot');
  for (const s of ['cape', 'hat-sombrero', 'hat-top-teal', 'glasses-round-red', 'hat-top-ink-x', ''])
    expect(avatarArt(`a1b2c3d4.${s}`, 'bot')).toEqual(face);
  expect(parseAccessory('toString')).toBeNull();
});

it('lets the hub store only seeds the web can draw', () => {
  for (const s of ['abcd', 'a1b2c3d4.hat', 'a1b2c3d4.hat-fedora-red', 'a1b2c3d4.sunglasses-aviator', 'a1b2c3d4.sunglasses-heart-pink', 'a1b2c3d4.glasses-cateye', 'a1b2c3d4.partyhat-dotted'])
    expect(validAvatarSeed(s)).toBe(true);
  for (const s of ['abc', 'a1b2c3d4.', 'a1b2c3d4.cape', 'a1b2c3d4.glasses-round-ink', 'a1b2c3d4.hat-top-teal', 'a1b2c3d4.hat.top', 'a b c d', 'a1b2c3d4.constructor'])
    expect(validAvatarSeed(s)).toBe(false);
  for (let i = 0; i < 200; i++) expect(validAvatarSeed(randomSeed())).toBe(true);
});

it('keeps the hub table equal to the web one', () => {
  expect(AVATAR_ACCESSORIES).toEqual(ACCESSORIES);
});
