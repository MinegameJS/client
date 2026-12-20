import{blockModel}from'./entity-models.js';
import{entityMaterial}from'./boxmodel.js';
import{Node}from'../gfx/scene.js';
import{mat4,D2R}from'../gfx/math.js';
// DecoratedPotPatterns (1.19.4): only these items have a side texture; any other shard,
// including air from an unknown id, falls back to the brick side (DecoratedPotRenderer.getMaterial).
const PATTERNS={pottery_shard_archer:'pottery_pattern_archer',pottery_shard_prize:'pottery_pattern_prize',pottery_shard_arms_up:'pottery_pattern_arms_up',pottery_shard_skull:'pottery_pattern_skull',brick:'decorated_pot_side'};
const SIDES=['back','left','right','front'];
// DecoratedPotBlockEntity.load: the first four string tags, non-strings become brick, short lists pad with brick;
// without a shards list the previous (default all-brick) list is kept.
export function potShards760(previous,data){
  const list=data?.shards;if(!Array.isArray(list))return previous||['minecraft:brick','minecraft:brick','minecraft:brick','minecraft:brick'];
  const out=list.slice(0,4).map(v=>typeof v==='string'?v:'minecraft:brick');while(out.length<4)out.push('minecraft:brick');return out;
}
export function potTextures760(shards){return Object.fromEntries(SIDES.map((side,i)=>{
  const id=String(shards[i]||'').replace(/^minecraft:/,'');return[side,'entity/decorated_pot/'+(PATTERNS[id]||PATTERNS.brick)+'.png'];
}));}
export function potFrame760(facing='south'){
  const m=mat4.create();mat4.translate(m,m,.5,0,.5);mat4.rotateY(m,m,(180-({south:0,west:90,north:180,east:270}[facing]??0))*D2R);mat4.translate(m,m,-.5,0,-.5);return m;
}
export function buildPot760(shards,facing='south',makeMaterial=path=>entityMaterial(path)){
  const root=new Node(),model=new Node(),materials=[],textures=potTextures760(shards);root.matrix=potFrame760(facing);model.scale.set(1/16,1/16,1/16);root.add(model);
  const base=makeMaterial('entity/decorated_pot/decorated_pot_base.png');base.state={...base.state,cull:true};materials.push(base);
  for(const part of Object.values(blockModel('decoratedPotBase',['neck','top','bottom']))){model.add(part.build());part.setMaterial(base);}
  const sides=blockModel('decoratedPotSides',SIDES);
  for(const side of SIDES){const part=sides[side],mat=makeMaterial(textures[side]);mat.state={...mat.state,cull:true};materials.push(mat);model.add(part.build());part.setMaterial(mat);}
  return{root,materials};
}
// SuspiciousSandRenderer.translations
const f=Math.fround;
export function brushTranslation760(face,dusted){const a=[.5,0,.5],d=f(f(f(dusted)/10)*.75);if(face===0)a[1]=f(f(-.23)-d);if(face===1)a[1]=f(.25+d);if(face===2)a[2]=f(.25-d);if(face===3)a[2]=f(f(.73)+d);if(face===4)a[0]=f(.25-d);if(face===5)a[0]=f(f(.73)+d);return a;}
