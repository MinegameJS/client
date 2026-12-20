// Debug line overlays: F3+B entity hitboxes (RenderManager.renderDebugBoundingBox) and F3+G chunk borders
// (DebugRendererChunkBorder). The F3 direction axes at the crosshair are drawn by the HUD (GuiIngame, 1.12).
import { FORMAT, colorParams } from '../gfx/device.js';
import { getBlock } from '../world/blocks.js';

const P_WHITE = colorParams(1, 1, 1, 1);
const MAX_SEGS = 4096;

class LineBatch {
  constructor(device, maxSegs = MAX_SEGS) {
    this.device = device;
    this.maxSegs = maxSegs;
    this.data = new Float32Array(Math.min(maxSegs, MAX_SEGS) * 2 * 9);
    this.mesh = device.createMesh(FORMAT.color, new Float32Array(2 * 9), { dynamic: true });
    this.n = 0;
  }
  begin() { this.n = 0; }
  line(x0, y0, z0, x1, y1, z1, r, g, b, a = 1) { this.line2(x0, y0, z0, r, g, b, a, x1, y1, z1, r, g, b, a); }
  // a segment with a colour per end (POSITION_COLOR lines)
  line2(x0, y0, z0, r0, g0, b0, a0, x1, y1, z1, r1, g1, b1, a1) {
    if (this.n >= this.maxSegs) return;
    if ((this.n + 1) * 18 > this.data.length) { const grown = new Float32Array(Math.min(this.maxSegs, this.data.length / 9) * 2 * 9); grown.set(this.data); this.data = grown; }
    const d = this.data;
    let o = this.n * 18;
    d[o] = x0; d[o + 1] = y0; d[o + 2] = z0; d[o + 3] = 0; d[o + 4] = 0; d[o + 5] = r0; d[o + 6] = g0; d[o + 7] = b0; d[o + 8] = a0;
    o += 9;
    d[o] = x1; d[o + 1] = y1; d[o + 2] = z1; d[o + 3] = 0; d[o + 4] = 0; d[o + 5] = r1; d[o + 6] = g1; d[o + 7] = b1; d[o + 8] = a1;
    this.n++;
  }
  // LevelRenderer.renderLineBox: the three edges leaving (x0, y0, z0) take (r, g2, b2) / (r2, g, b2) / (r2, g2, b), the rest (r, g, b)
  lineBox(x0, y0, z0, x1, y1, z1, r, g, b, a, r2, g2, b2) {
    this.line(x0, y0, z0, x1, y0, z0, r, g2, b2, a); this.line(x0, y0, z0, x0, y1, z0, r2, g, b2, a); this.line(x0, y0, z0, x0, y0, z1, r2, g2, b, a);
    this.line(x1, y0, z0, x1, y1, z0, r, g, b, a); this.line(x1, y1, z0, x0, y1, z0, r, g, b, a); this.line(x0, y1, z0, x0, y1, z1, r, g, b, a);
    this.line(x0, y1, z1, x0, y0, z1, r, g, b, a); this.line(x0, y0, z1, x1, y0, z1, r, g, b, a); this.line(x1, y0, z1, x1, y0, z0, r, g, b, a);
    this.line(x0, y1, z1, x1, y1, z1, r, g, b, a); this.line(x1, y0, z1, x1, y1, z1, r, g, b, a); this.line(x1, y1, z0, x1, y1, z1, r, g, b, a);
  }
  // RenderGlobal.drawOutlinedBoundingBox
  box(x0, y0, z0, x1, y1, z1, r, g, b, a = 1) {
    this.line(x0, y0, z0, x1, y0, z0, r, g, b, a); this.line(x1, y0, z0, x1, y0, z1, r, g, b, a);
    this.line(x1, y0, z1, x0, y0, z1, r, g, b, a); this.line(x0, y0, z1, x0, y0, z0, r, g, b, a);
    this.line(x0, y1, z0, x1, y1, z0, r, g, b, a); this.line(x1, y1, z0, x1, y1, z1, r, g, b, a);
    this.line(x1, y1, z1, x0, y1, z1, r, g, b, a); this.line(x0, y1, z1, x0, y1, z0, r, g, b, a);
    this.line(x0, y0, z0, x0, y1, z0, r, g, b, a); this.line(x1, y0, z0, x1, y1, z0, r, g, b, a);
    this.line(x1, y0, z1, x1, y1, z1, r, g, b, a); this.line(x0, y0, z1, x0, y1, z1, r, g, b, a);
  }
  draw(d, state) {
    if (!this.n) return;
    this.device.updateMesh(this.mesh, this.data.subarray(0, this.n * 18));
    d.draw({ mesh: this.mesh, pipeline: 'color', params: P_WHITE, primitive: 'lines', state });
  }
}

export class DebugLines {
  constructor(game) {
    this.game = game;
    this.boxes = new LineBatch(game.device);
    const draw = (d) => this.boxes.draw(d, { blend: 'alpha', depthWrite: false, cull: false });
    draw.order = 20; draw.profileName = 'debugLines';
    game.renderer.extraDraws.push(draw);
    // StructureBlockRenderer lines
    this.structures = new LineBatch(game.device, 1 << 19);
    const drawStructures = (d) => this.structures.draw(d, { blend: 'alpha', depthWrite: true, cull: false });
    drawStructures.order = 19; drawStructures.profileName = 'structureLines';
    game.renderer.extraDraws.push(drawStructures);
  }

  update(partial) {
    const g = this.game;
    this.boxes.begin();
    if (g.showHitboxes) {
      const er = g.entityRenderer;
      const list = [...g.entities.all()];
      if (g.entities.self && g.thirdPerson > 0) list.push(g.entities.self);
      for (const e of list) {
        if (e.invisible || e.kind === 'dragonPart') continue;
        const v = er.visuals.get(e.id);
        if (!v || !v.root.visible || (v.yawGroup && !v.yawGroup.visible)) continue;
        const p = g.entities.interp(e, partial);
        const hw = (e.width || 0) / 2, h = e.height || 0;
        if (e.box) { const b = e.box; this.boxes.box(b[0], b[1], b[2], b[3], b[4], b[5], 1, 1, 1, 1); continue; }
        this.boxes.box(p.x - hw, p.y, p.z - hw, p.x + hw, p.y + h, p.z + hw, 1, 1, 1, 1);
        if (e.kind === 'mob' || e.kind === 'player') {
          // eye height (red) and look vector x2 (blue)
          const ey = p.y + (e.eyeHeight || h * 0.85);
          this.boxes.box(p.x - hw, ey - 0.01, p.z - hw, p.x + hw, ey + 0.01, p.z + hw, 1, 0, 0, 1);
          const yaw = (e.prevHeadYaw !== undefined ? e.prevHeadYaw + wrap(e.headYaw - e.prevHeadYaw) * partial : e.yaw) * Math.PI / 180;
          const pitch = (e.prevPitch !== undefined ? e.prevPitch + (e.pitch - e.prevPitch) * partial : e.pitch || 0) * Math.PI / 180;
          const lx = -Math.sin(yaw) * Math.cos(pitch), ly = -Math.sin(pitch), lz = Math.cos(yaw) * Math.cos(pitch);
          this.boxes.line(p.x, ey, p.z, p.x + lx * 2, ey + ly * 2, p.z + lz * 2, 0, 0, 1, 1);
        }
      }
    }
    if (g.showChunkBorders) this._chunkBorders(partial);
    this.structures.begin();
    this._structureBlocks();
  }

  // StructureBlockRenderer: only for a player who can use command blocks or a spectator, within 64 blocks of the
  // view entity, only in SAVE or LOAD mode with a size of at least 1. The bounding box (SAVE, or LOAD with
  // showBoundingBox) runs through the mirrored and rotated corners, tinted where it leaves the origin corner; SAVE with
  // showAir adds a small box per air block (blue) and structure void (red).
  // WebGL lines are 1 px: native line widths and the black under-pass of the markers are not reproduced.
  _structureBlocks() {
    const g = this.game, w = g.world, B = this.structures;
    if (!g.canUseCommandBlock() && g.gameMode !== 3) return;
    const vx = g.player.x, vy = g.player.y, vz = g.player.z;
    for (const [k, s] of g.structureBlocks) {
      const [tx, ty, tz] = k.split(',').map(Number);
      if (getBlock(w.getState(tx, ty, tz))?.name !== 'structure_block') continue;
      if ((tx + 0.5 - vx) ** 2 + (ty + 0.5 - vy) ** 2 + (tz + 0.5 - vz) ** 2 >= 4096) continue;
      const sx = s.sizeX | 0, sy = s.sizeY | 0, sz = s.sizeZ | 0;
      if (sx < 1 || sy < 1 || sz < 1) continue;
      const mode = s.mode;
      if (mode !== 'SAVE' && mode !== 'LOAD') continue;
      const ox = s.posX | 0, oy = s.posY | 0, oz = s.posZ | 0;
      const y0 = ty + oy - 0.01, y1 = y0 + sy + 0.02;
      let mx = sx + 0.02, mz = sz + 0.02;
      if (s.mirror === 'LEFT_RIGHT') mz = -mz; else if (s.mirror === 'FRONT_BACK') mx = -mx;
      let x0, z0, x1, z1;
      switch (s.rotation) {
        case 'CLOCKWISE_90': x0 = tx + (mz < 0 ? ox - 0.01 : ox + 1.01); z0 = tz + (mx < 0 ? oz + 1.01 : oz - 0.01); x1 = x0 - mz; z1 = z0 + mx; break;
        case 'CLOCKWISE_180': x0 = tx + (mx < 0 ? ox - 0.01 : ox + 1.01); z0 = tz + (mz < 0 ? oz - 0.01 : oz + 1.01); x1 = x0 - mx; z1 = z0 - mz; break;
        case 'COUNTERCLOCKWISE_90': x0 = tx + (mz < 0 ? ox + 1.01 : ox - 0.01); z0 = tz + (mx < 0 ? oz - 0.01 : oz + 1.01); x1 = x0 + mz; z1 = z0 - mx; break;
        default: x0 = tx + (mx < 0 ? ox + 1.01 : ox - 0.01); z0 = tz + (mz < 0 ? oz + 1.01 : oz - 0.01); x1 = x0 + mx; z1 = z0 + mz;
      }
      if (mode === 'SAVE' || s.showboundingbox) {
        // renderBox: a line strip, 255 alpha, 223 / 127 channels (2 px natively)
        const G = [223 / 255, 223 / 255, 223 / 255], R = [223 / 255, 127 / 255, 127 / 255], Bl = [127 / 255, 127 / 255, 223 / 255], Gr = [127 / 255, 223 / 255, 127 / 255];
        const strip = [[x0, y0, z0, G], [x1, y0, z0, R], [x1, y0, z1, G], [x0, y0, z1, G], [x0, y0, z0, Bl], [x0, y1, z0, Gr], [x1, y1, z0, G], [x1, y1, z1, G],
          [x0, y1, z1, G], [x0, y1, z0, G], [x0, y1, z1, G], [x0, y0, z1, G], [x1, y0, z1, G], [x1, y1, z1, G], [x1, y1, z0, G], [x1, y0, z0, G]];
        for (let i = 1; i < strip.length; i++) { const a = strip[i - 1], b = strip[i]; B.line2(a[0], a[1], a[2], ...a[3], 1, b[0], b[1], b[2], ...b[3], 1); }
      }
      if (mode === 'SAVE' && s.showair) {
        const bx = tx + ox, by = ty + oy, bz = tz + oz;
        for (let x = bx; x < bx + sx; x++) for (let y = by; y < by + sy; y++) for (let z = bz; z < bz + sz; z++) {
          const b = getBlock(w.getState(x, y, z)), air = !!b?.isAir, voidBlock = b?.name === 'structure_void';
          if (!air && !voidBlock) continue;
          const e = air ? 0.05 : 0;
          const ax = Math.fround(x - tx + 0.45) + tx - e, ay = Math.fround(y - ty + 0.45) + ty - e, az = Math.fround(z - tz + 0.45) + tz - e;
          const cx = Math.fround(x - tx + 0.55) + tx + e, cy = Math.fround(y - ty + 0.55) + ty + e, cz = Math.fround(z - tz + 0.55) + tz + e;
          if (air) B.box(ax, ay, az, cx, cy, cz, 0.5, 0.5, 1, 1); else B.box(ax, ay, az, cx, cy, cz, 1, 0.25, 0.25, 1);
        }
      }
    }
  }

  // DebugRendererChunkBorder: red lines at the neighbouring chunks' corners, yellow every 2 blocks along this chunk's
  // edges and every 2 blocks up, blue at its corners and every 16 blocks up (lines from y 0 to 256)
  _chunkBorders() {
    const g = this.game, B = this.boxes;
    const cx = Math.floor(g.player.x / 16) * 16, cz = Math.floor(g.player.z / 16) * 16;
    for (let n = -16; n <= 32; n += 16) for (let m = -16; m <= 32; m += 16) B.line(cx + n, 0, cz + m, cx + n, 256, cz + m, 1, 0, 0, 1);
    const Y = [1, 1, 0, 1];
    for (let n = 2; n < 16; n += 2) {
      B.line(cx + n, 0, cz, cx + n, 256, cz, ...Y); B.line(cx + n, 0, cz + 16, cx + n, 256, cz + 16, ...Y);
      B.line(cx, 0, cz + n, cx, 256, cz + n, ...Y); B.line(cx + 16, 0, cz + n, cx + 16, 256, cz + n, ...Y);
    }
    const ring = (y, c) => {
      B.line(cx, y, cz, cx, y, cz + 16, ...c); B.line(cx, y, cz + 16, cx + 16, y, cz + 16, ...c);
      B.line(cx + 16, y, cz + 16, cx + 16, y, cz, ...c); B.line(cx + 16, y, cz, cx, y, cz, ...c);
    };
    for (let y = 0; y <= 256; y += 2) if (y % 16) ring(y, Y);
    const Bl = [0.25, 0.25, 1, 1];
    for (const n of [0, 16]) for (const m of [0, 16]) B.line(cx + n, 0, cz + m, cx + n, 256, cz + m, ...Bl);
    for (let y = 0; y <= 256; y += 16) ring(y, Bl);
  }
}

function wrap(a) { a %= 360; if (a >= 180) a -= 360; if (a < -180) a += 360; return a; }
