import { CLUSTER, PAGE, PRODUCT } from './config';

export default [
  {
    name:      PAGE,
    path:      `/c/:cluster/${ PRODUCT }`,
    component: () => import('./pages/QuestionsGenerator.vue'),
    meta:      { product: PRODUCT, cluster: CLUSTER },
  },
];
