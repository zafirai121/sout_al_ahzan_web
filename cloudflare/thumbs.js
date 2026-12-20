// The small copies of a cover, beside it in the R2 bucket: thumbs/<size>/<the
// cover's key>, each a WebP whose shorter side is <size> px (or the cover's
// own when smaller). 640 for cards and the mini player; 384 and 192 for the
// rows and the small tiles of the lists, a tenth of the bytes of the 640 one
// there (3.9 KB against 44 KB on average at 192). Made by the "Cover
// thumbnails" workflow (scripts/thumbs.mjs, whose SIZES match these) through
// functions/api/thumbs.js; a cover removed takes all of them with it
// (cloudflare/copies.js, functions/api/admin/library.js).
export const THUMB_SIZES = [192, 384, 640];

/** The size asked for (?size=), 640 when not given; null when not one of ours. */
export function thumbSize(param) {
  if (param == null || param === '') return 640;
  const size = Number(param);
  return THUMB_SIZES.includes(size) ? size : null;
}

export const thumbPrefix = (size) => `thumbs/${size}/`;

/** Every small copy a cover may have, to be removed with it. */
export const thumbKeys = (key) => THUMB_SIZES.map((size) => thumbPrefix(size) + key);
