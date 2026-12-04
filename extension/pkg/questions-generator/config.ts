// No dashes: Rancher reads the product from the route name c-cluster-<product> up to the next dash.
export const PRODUCT = 'qgen';
/** AI Factory, ClusterRepos and Blueprints live in Rancher's local cluster. */
export const CLUSTER = 'local';
export const PAGE = `c-cluster-${ PRODUCT }`;
