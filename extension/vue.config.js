const config = require('@rancher/shell/vue.config'); // eslint-disable-line @typescript-eslint/no-var-requires
const addSharedPackages = require('./shared');

const base = config(__dirname, { excludes: [] });
const configure = base.configureWebpack;

module.exports = {
  ...base,
  configureWebpack(webpack) {
    const out = typeof configure === 'function' ? configure(webpack) : undefined;

    addSharedPackages(webpack);

    return out;
  },
};
