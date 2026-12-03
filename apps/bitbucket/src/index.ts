import Resolver from '@forge/resolver';

const resolver = new Resolver();

resolver.define('health', () => ({
  app: 'pranata',
  status: 'ok',
}));

export const handler = resolver.getDefinitions();
