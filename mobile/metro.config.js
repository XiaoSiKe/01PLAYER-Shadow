const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
const shared = path.resolve(__dirname, '../shared');
config.watchFolders = [...new Set([...config.watchFolders, shared])];
config.resolver.resolveRequest = (context, name, platform) => {
  if (name === '@turf/distance' && context.originModulePath === path.join(shared, 'run-distance.js')) {
    return context.resolveRequest(
      { ...context, originModulePath: path.resolve(__dirname, 'index.js') },
      name,
      platform,
    );
  }
  return context.resolveRequest(context, name, platform);
};
module.exports = config;
