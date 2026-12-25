import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { modules } from './helpers/journalFs.mts';

type Language = import('../src/i18n/index.ts').Language;
type Strings = import('../src/i18n/index.ts').Strings;
type Safety = typeof import('../src/i18n/safety.ts').safety;
type Locale = { languageCode: string; languageTag?: string; regionCode?: string };

const directory = new URL('../src/i18n/', import.meta.url);
const permissions = new URL('../locales/', import.meta.url);
const languages = readdirSync(directory)
  .filter((file) => file.endsWith('.ts') && file !== 'index.ts' && file !== 'safety.ts')
  .map((file) => file.slice(0, -3))
  .sort();

function loadLocale(locale: Locale, isRTL = false) {
  const load = modules({
    'expo-localization': { getLocales: () => [locale] },
    'react-native': { I18nManager: { isRTL } },
  });
  const index = load(fileURLToPath(new URL('index.ts', directory))) as {
    lang: Language;
    t: Strings;
    rtl: boolean;
  };
  const { safety } = load(fileURLToPath(new URL('safety.ts', directory))) as { safety: Safety };
  return { ...index, safety };
}

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
  }
  if (typeof value === 'function') return { parameters: value.length };
  return typeof value;
}

test('all 16 UI languages have matching string, safety and permission keys', () => {
  assert.equal(languages.length, 16);
  assert.deepEqual(readdirSync(permissions).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort(), languages);
  const english = loadLocale({ languageCode: 'en' });
  const englishPermissions = readPermissions('en');

  for (const language of languages) {
    const code = language.startsWith('zh-') ? 'zh' : language;
    const { lang, t, safety } = loadLocale({ languageCode: code, languageTag: language });
    assert.equal(lang, language);
    assert.deepEqual(shape(t), shape(english.t), `UI translation shape for ${language}`);
    assert.deepEqual(shape(safety), shape(english.safety), `safety translation shape for ${language}`);
    assert.deepEqual(shape(readPermissions(language)), shape(englishPermissions), `permission shape for ${language}`);
    assert.notEqual(t.rulesAgree, t.rulesEnable, `independent sharing choices for ${language}`);
    for (const [key, value] of Object.entries(safety)) {
      assert.ok(value.trim().length, `${language}.${key}`);
      if (language !== 'en') assert.notEqual(value, english.safety[key as keyof Safety], `${language}.${key}`);
    }
  }
});

test('safety strings follow the UI language for Chinese variants, Arabic and fallback', () => {
  const hongKong = loadLocale({ languageCode: 'zh', regionCode: 'HK' });
  const mainland = loadLocale({ languageCode: 'zh', languageTag: 'zh-CN' });
  const arabic = loadLocale({ languageCode: 'ar' }, true);
  const fallback = loadLocale({ languageCode: 'unsupported' });
  assert.equal(hongKong.lang, 'zh-Hant');
  assert.equal(mainland.lang, 'zh-Hans');
  assert.notEqual(hongKong.safety.restartAI, mainland.safety.restartAI);
  assert.equal(arabic.rtl, true);
  assert.match(arabic.safety.recovery, /\p{Script=Arabic}/u);
  assert.equal(fallback.lang, 'en');
  assert.deepEqual(fallback.safety, loadLocale({ languageCode: 'en' }).safety);
});

function readPermissions(language: string) {
  return JSON.parse(readFileSync(new URL(`${language}.json`, permissions), 'utf8')) as { ios: Record<string, string> };
}
