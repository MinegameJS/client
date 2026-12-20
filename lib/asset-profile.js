// What the shared asset build (lib/asset-build.js) produces for this branch's Minecraft version.
'use strict';
const mcassets = require('./mcassets');
module.exports = {
  version: mcassets.MC_VERSION,
  packFormat: mcassets.MC_VERSION === '1.15.2' ? 5 : 4,
  textureDirs: ['block', 'item'],
  indexFilter: (name) => name.startsWith('minecraft/'),
  jarLangAuthoritative: null,
  recipesFromData: true,
  recipeBundle: true,
  guiSprites: false,
  manifest: true,
};
