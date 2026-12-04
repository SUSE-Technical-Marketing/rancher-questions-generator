const addSharedPackages = require('../../shared'); // eslint-disable-line @typescript-eslint/no-var-requires

const base = require('./.shell/pkg/vue.config')(__dirname);
const configure = base.configureWebpack;

module.exports = {
  ...base,
  configureWebpack(webpack) {
    const out = configure(webpack);

    addSharedPackages(webpack);

    return out;
  },
};
