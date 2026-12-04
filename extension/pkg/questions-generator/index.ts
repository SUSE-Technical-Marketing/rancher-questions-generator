import { importTypes } from '@rancher/auto-import';
import type { IPlugin } from '@shell/core/types';
import routes from './routing';

export default function(plugin: IPlugin): void {
  importTypes(plugin);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  plugin.metadata = require('./package.json');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  plugin.addProduct(require('./product'));
  plugin.addRoutes(routes);
}
