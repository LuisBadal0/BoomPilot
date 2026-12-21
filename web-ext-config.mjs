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
    'package-lock.json',
    // Secrets and logs that .gitignore hides from git status. web-ext already
    // leaves out dotfiles such as .env.
    '**/*.pem',
    '**/*.key',
    '**/*.pfx',
    '**/*.p12',
    '**/credentials*.json',
    '**/tokens*.json',
    '**/private',
    '**/private/**',
    '**/secrets',
    '**/secrets/**',
    '**/*.log',
    '**/*.tmp'
  ]
};
