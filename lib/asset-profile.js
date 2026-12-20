// What the shared asset build (lib/asset-build.js) produces for this branch's Minecraft version.
'use strict';
module.exports = {
  version: '1.20.6',
  packFormat: 32,
  textureDirs: ['block', 'item'],
  indexFilter: (name) => name.startsWith('minecraft/'),
  jarLangAuthoritative: null,
  recipesFromData: true,
  recipeBundle: true,
  guiSprites: true,
  manifest: true,
  // entity models: LayerDefinitions run in the JS JVM; needs the server jar (libraries) and mappings
  entityModels: 'jvm-layers',
};
