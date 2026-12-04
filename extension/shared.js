/**
 * Webpack settings shared by the dev app and the extension package build:
 * the generator's TypeScript packages (../packages) are compiled from source,
 * and they must use this project's Vue and yaml, not the copies Bun installed
 * at the repository root (two Vue instances break reactivity and inject()).
 */
const path = require('path');

const root = path.resolve(__dirname, '..');
const here = (m) => path.dirname(require.resolve(`${ m }/package.json`, { paths: [__dirname] }));

module.exports = function addSharedPackages(config) {
  Object.assign(config.resolve.alias, {
    '@rqg/core': path.join(root, 'packages/core/src'),
    '@rqg/ui':   path.join(root, 'packages/ui/src'),
    '@rqg/app':  path.join(root, 'packages/app/src'),
    vue$:        path.join(here('vue'), 'index.js'),
    yaml$:       path.join(here('yaml'), 'dist/index.js'),
  });
  config.resolve.symlinks = true;

  // ts-loader finds no tsconfig for ../packages and would compile them to ES5, where
  // for...of over a Map or Set (and spreading their iterators) silently does nothing.
  for (const rule of config.module.rules) {
    for (const use of rule.use ?? []) {
      if (typeof use === 'object' && String(use.loader).includes('ts-loader')) {
        use.options = { ...use.options, compilerOptions: { ...use.options?.compilerOptions, target: 'ES2020' } };
      }
    }
  }
};
