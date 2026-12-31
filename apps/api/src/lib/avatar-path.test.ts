import { avatarPath } from '@jc/types';
import { describe, expect, it } from 'vitest';

describe('avatarPath', () => {
  it('gives no path for a member without a picture', () => {
    expect(avatarPath('u1', null)).toBeNull();
    expect(avatarPath('u1', '')).toBeNull();
  });

  it('names the member, not the stored address', () => {
    expect(avatarPath('u1', 'https://img.test/me.png')).toMatch(/^\/api\/avatars\/u1\?v=[0-9a-z]{1,2}$/);
  });

  it('stays the same for one address and nearly always differs for another', () => {
    const paths = Array.from({ length: 200 }, (_, i) => avatarPath('u1', `https://img.test/${i}.png`));
    expect(paths).toEqual(Array.from({ length: 200 }, (_, i) => avatarPath('u1', `https://img.test/${i}.png`)));
    const next = paths.filter((p, i) => i > 0 && p === paths[i - 1]);
    expect(next.length).toBeLessThan(3);
  });

  it('has a short mark that very many addresses share', () => {
    const marks = new Set(Array.from({ length: 20_000 }, (_, i) => avatarPath('u1', `https://img.test/u/${i}?s=80`)));
    expect(marks.size).toBeGreaterThan(900);
    expect(marks.size).toBeLessThanOrEqual(1024);
  });

  it('keeps an id with other characters inside its own path segment', () => {
    expect(avatarPath('a/b?c', 'https://img.test/a.png')).toMatch(/^\/api\/avatars\/a%2Fb%3Fc\?v=/);
  });
});
