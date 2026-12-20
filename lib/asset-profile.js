// What the shared asset build (lib/asset-build.js) produces for this branch's Minecraft version.
'use strict';
const mcassets = require('./mcassets');
module.exports = {
  version: mcassets.MC_VERSION,
  packFormat: mcassets.MC_VERSION === '1.19.4' ? 13 : mcassets.MC_VERSION === '1.18.2' ? 8 : mcassets.MC_VERSION === '1.17.1' ? 7 : mcassets.MC_VERSION === '1.16.5' ? 6 : 5,
  textureDirs: ['block', 'item'],
  indexFilter: (name) => name.startsWith('minecraft/'),
  jarLangAuthoritative: null,
  recipesFromData: true,
  recipeBundle: true,
  guiSprites: false,
  manifest: true,
};
