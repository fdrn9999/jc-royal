import { Modal } from '@jc/ui';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test } from 'vitest';
import { I18nProvider, loadLocale } from '../src/lib/i18n';

// The ✕ of a dialog is a picture only: its name is all a screen reader has, so it is in the page's language.
const at = (search: string) => {
  (globalThis as { window?: unknown }).window = { location: { search } };
};
const closeName = (closeLabel?: string) => {
  const dialog = h(Modal, { open: true, onClose: () => {}, title: 'T', closeLabel, children: 'B' });
  return /<button[^>]*aria-label="([^"]*)"/.exec(renderToStaticMarkup(h(I18nProvider, null, dialog)))?.[1];
};

beforeEach(() => at(''));

test('a dialog names its close button in Korean', () => {
  expect(closeName()).toBe('닫기');
});

test('a dialog names its close button in English', async () => {
  await loadLocale('en');
  at('?lang=en');
  expect(closeName()).toBe('Close');
});

test("a dialog's own name for the button wins", () => {
  expect(closeName('미리보기 닫기')).toBe('미리보기 닫기');
});
