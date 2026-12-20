// What the shared asset build (lib/asset-build.js) produces for this branch's Minecraft version.
'use strict';
const mcassets = require('./mcassets');
module.exports = {
  version: mcassets.MC_VERSION,
  packFormat: 4,
  textureDirs: ['block', 'item'],
  indexFilter: (n) => n === 'minecraft/sounds.json' || n.startsWith('minecraft/lang/') || n.startsWith('minecraft/sounds/'),
  jarLangAuthoritative: 'minecraft/lang/en_us.json',
  recipesFromData: true,
  recipeBundle: true,
  guiSprites: false,
  manifest: false,
};
