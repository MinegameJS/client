const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { nativeLayers } = require("./jvm/node");

const EXPECTED = "05b6f1c6b46a29d6ea82b4e0d42190e42402030f";

function sha1(data) {
  return crypto.createHash("sha1").update(data).digest("hex");
}

exports.extractModels = function extractModels(jar) {
  const root = path.join(__dirname, "..");
  const cache = path.join(root, "cache", "port-1.20.6");
  if (sha1(jar.data) !== EXPECTED) throw new Error("Native model extraction requires the pinned 1.20.6 jar");
  // LayerDefinitions.createRoots() + bakeRoot() run in the JS JVM (lib/jvm), no Java installation needed
  const layers = nativeLayers(cache, "1.20.6");
  const specs = {...JSON.parse(fs.readFileSync(path.join(root, "tools", "port-1.19.4", "model-layers.json"))),...JSON.parse(fs.readFileSync(path.join(root,"tools","port-1.20.6","model-layers.json")))};
  const models = {};
  const errors = [];
  const named = (layer) => new Map(layer.parts.flatMap((part) => Object.entries(part.namedChildren)));

  for (const [key, spec] of Object.entries(specs)) {
    try {
      if (key === "bed") {
        const head = layers[spec.headLayer];
        const foot = layers[spec.footLayer];
        if (!head || !foot) throw new Error("Missing native bed layer");
        const offset = head.parts.length;
        const h = named(head);
        const f = named(foot);
        const parts = [
          ...head.parts,
          ...foot.parts.map((part) => ({
            ...part,
            children: part.children.map((index) => index + offset)
          }))
        ];
        models[key] = {
          parts,
          fields: [
            h.get("main"),
            f.get("main") + offset,
            [
              f.get("left_leg") + offset,
              h.get("left_leg"),
              f.get("right_leg") + offset,
              h.get("right_leg")
            ]
          ],
          nums: [],
          nativeLayer: [spec.headLayer, spec.footLayer]
        };
        continue;
      }

      const layer = layers[spec.layer];
      if (!layer) throw new Error("Missing native layer " + spec.layer);
      const names = named(layer);
      const id = (name) => {
        if (name === null) return null;
        if (name === "$root") return layer.root;
        const value = names.get(name);
        if (value === undefined) throw new Error("Missing native part " + name);
        return value;
      };
      models[key] = {
        parts: layer.parts,
        fields: spec.fields.map((value) => Array.isArray(value) ? value.map(id) : id(value)),
        nums: [],
        slotNames: spec.fields,
        nativeLayer: spec.layer
      };
    } catch (error) {
      errors.push(key + ": " + error.message);
    }
  }

  return { models, errors };
};
