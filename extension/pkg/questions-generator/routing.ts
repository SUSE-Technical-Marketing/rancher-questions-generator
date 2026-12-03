import { CLUSTER, PAGE, PRODUCT } from './config';

// 'plain': Rancher's header and icon bar without a product side menu, like the Extensions page.
export default [
  {
    parent: 'plain',
    route:  {
      name:      PAGE,
      path:      `/c/:cluster/${ PRODUCT }`,
      component: () => import('./pages/QuestionsGenerator.vue'),
      meta:      { product: PRODUCT, cluster: CLUSTER },
    },
  },
];
