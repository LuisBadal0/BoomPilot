// Settings for `npx web-ext lint` and `npx web-ext build`: package only the
// files the extension needs.
export default {
  ignoreFiles: [
    'assets/*.png',
    '*.png',
    '*.md',
    'LICENSE',
    'scripts',
    'test',
    'web-ext-config.mjs',
    'package.json',
    'package-lock.json'
  ]
};
