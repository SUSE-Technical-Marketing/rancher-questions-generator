import type { IPlugin } from '@shell/core/types';
import { CLUSTER, PAGE, PRODUCT } from './config';

export function init($plugin: IPlugin, store: any): void {
  const { product } = $plugin.DSL(store, PRODUCT);

  product({
    // Rancher tints the menu SVG to the theme.
    svg:                 require('./icon.svg'),
    inStore:             'management',
    isMultiClusterApp:   true,
    showClusterSwitcher: false,
    weight:              90,
    to:                  {
      name:   PAGE,
      params: { cluster: CLUSTER },
      meta:   { product: PRODUCT, cluster: CLUSTER },
    },
  } as Record<string, unknown>);
}
