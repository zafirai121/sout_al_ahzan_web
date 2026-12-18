// Searching by a line of a poem: the words as search compares them, and how
// close a typed line comes to a track's words (cloudflare/search_text.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOUND_AT, lineScore, normalizeArabic, searchDoc, searchQuery, searchWords, withoutMarks, wordTrigrams,
} from '../../cloudflare/search_text.js';

test('oneFormForEachLetterAsAsked', () => {
  // أ/إ/آ → ا، ة → ه، ى → ي، چ → ج، گ → ك
  assert.equal(normalizeArabic('أإآ'), 'ااا');
  assert.equal(normalizeArabic('فاطمة'), 'فاطمه');
  assert.equal(normalizeArabic('مصطفى'), 'مصطفي');
  assert.equal(normalizeArabic('چا'), 'جا');
  assert.equal(normalizeArabic('فوگ الراس'), 'فوك الراس');
  // And the look-alikes of the same letters, and the hamzas on waw and ya
  assert.equal(normalizeArabic('ٱلحسين یا ڤ پ ک'), 'الحسين يا ف ب ك');
  assert.equal(normalizeArabic('سؤال رئيس'), 'سوال رييس');
});

test('noHarakatNoTatweelNoPunctuation', () => {
  assert.equal(normalizeArabic('يَا حُسَيْنُ'), 'يا حسين');
  assert.equal(normalizeArabic('انه دوم بخيــــر'), 'انه دوم بخير');
  assert.equal(normalizeArabic('  يا  مظلوم!! ،  (يا حسين) '), 'يا مظلوم يا حسين');
  // A shadda and a madda written as their own marks
  assert.equal(normalizeArabic('مُحَمَّد'), 'محمد');
  assert.equal(normalizeArabic('ا\u0653ه'), 'اه');
  assert.equal(normalizeArabic('١٤٤٤ ۱۲'), '1444 12');
  assert.equal(normalizeArabic(''), '');
  assert.equal(normalizeArabic(null), '');
  assert.deepEqual(searchWords('  '), []);
});

test('marksOffLettersKept', () => {
  // As kept to read: the letters stay as written (only search compares them as one)
  assert.equal(withoutMarks('أَنَا دَوْمٌ بِخَيْرٍ'), 'أنا دوم بخير');
  assert.equal(withoutMarks('گـلبي'), 'گلبي');
});

test('trigramsAsPostgresTakesThem', () => {
  assert.deepEqual(wordTrigrams('يا'), ['  ي', ' يا', 'يا ']);
});

const DOC = searchDoc([
  'كأن الطير فوگ الراس من هيبته',
  'مثل للهيبة والسطوة',
  'انه دوم بخير وانت بخير',
]);

test('aLineTypedIsFoundWhateverItsSpelling', () => {
  assert.equal(lineScore(searchQuery('كأن الطير فوك الراس'), DOC), 1);
  // Typed with harakat, ة for ه, without the hamza
  assert.equal(lineScore(searchQuery('مَثَل للهيبه والسطوه'), DOC), 1);
  assert.ok(lineScore(searchQuery('كان الطير فوق الراس'), DOC) >= FOUND_AT);
});

test('wordsFarApartAreNotALine', () => {
  // Each word is in the words, but not near each other
  assert.ok(lineScore(searchQuery('الطير والسطوة وانت'), DOC) < FOUND_AT);
  assert.ok(lineScore(searchQuery('يا زهراء يا مظلومة'), DOC) < FOUND_AT);
  assert.equal(lineScore(searchQuery(''), DOC), 0);
  assert.equal(lineScore(searchQuery('الطير'), searchDoc('')), 0);
});

test('aWordLeftOutOrHeardWrongStillFindsIt', () => {
  assert.ok(lineScore(searchQuery('انه دوم بخير بخير'), DOC) >= FOUND_AT);
  assert.ok(lineScore(searchQuery('انه دايم بخير'), DOC) >= FOUND_AT);
});
