// What the shared asset build (lib/asset-build.js) produces for this branch's Minecraft version.
'use strict';
const mcassets = require('./mcassets');
module.exports = {
  version: mcassets.MC_VERSION,
  packFormat: 1,
  textureDirs: ['blocks', 'items'],
  indexFilter: (n) => n === 'minecraft/sounds.json' || n.startsWith('minecraft/lang/') || n.startsWith('minecraft/sounds/'),
  jarLangAuthoritative: 'minecraft/lang/en_US.lang',
  recipesFromData: false,
  recipeBundle: false,
  guiSprites: false,
  manifest: false,
};
