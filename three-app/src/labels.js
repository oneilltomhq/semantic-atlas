// In-scene topic labels: billboarded canvas-texture sprites at cluster
// anchors, one THREE.Group per hierarchy level. Canvas sprites (not a text
// lib) because the WebGPU renderer path is picky about third-party text.
import * as THREE from 'three/webgpu';

const MAX_CHARS = 26;      // longer labels truncate with an ellipsis
const FONT_PX = 46;        // texture resolution; world size is set via scale
const PAD = 14;            // canvas padding so the halo doesn't clip

// Screen-height readability band: below MIN px fade out (unreadable); above
// a fraction of the viewport start fading (you've flown past it; the finer
// level takes over). The upper band is relative so small windows don't fill
// with billboard-sized text.
const READ_MIN_PX = 9, READ_FULL_PX = 16;
const BIG_FULL_VH = 0.085, BIG_GONE_VH = 0.16;

const FADE_SPEED = 6;      // group crossfade ~0.35s
const SPRITE_SPEED = 8;    // per-label declutter fade ~0.25s

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function makeLabelTexture(text) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `600 ${FONT_PX}px system-ui, sans-serif`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + PAD * 2;
  const h = FONT_PX + PAD * 2;
  canvas.width = w;
  canvas.height = h;

  // Soft dark halo (shadow passes) + thin stroke: legible over bright points
  // without a boxy plate behind the text.
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(5, 6, 10, 0.95)';
  ctx.shadowBlur = 8;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(5, 6, 10, 0.85)';
  ctx.lineWidth = 5;
  ctx.strokeText(text, w / 2, h / 2 + 2);
  ctx.strokeText(text, w / 2, h / 2 + 2);
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fillText(text, w / 2, h / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, aspect: w / h };
}

export function createLabelSystem(scene) {
  const groups = {};        // level -> THREE.Group of sprites
  let currentLevel = null;
  let highlight = null;     // isolated topic id: its label stays, others dim
  const _v = new THREE.Vector3();

  // anchors: [{topicId, label, count, position: THREE.Vector3}]
  // baseHeight: world-units text height for an average topic at this level.
  function buildLevel(level, anchors, baseHeight) {
    if (groups[level]) return groups[level];
    const group = new THREE.Group();
    group.visible = false;
    group.userData = { fade: 0, fadeTarget: 0 };
    const maxCount = Math.max(...anchors.map(a => a.count), 1);

    for (const a of anchors) {
      const text = a.label.length > MAX_CHARS
        ? a.label.slice(0, MAX_CHARS - 1).trimEnd() + '…' : a.label;
      const { texture, aspect } = makeLabelTexture(text);
      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      // Bigger topics get bigger type, sublinearly, so small ones stay legible.
      const f = 0.72 + 0.55 * Math.sqrt(a.count / maxCount);
      const height = baseHeight * f;
      sprite.scale.set(height * aspect, height, 1);
      sprite.position.copy(a.position);
      sprite.renderOrder = 10;
      sprite.userData = { topicId: a.topicId, count: a.count, aspect, o: 0, target: 0 };
      group.add(sprite);
    }

    groups[level] = group;
    scene.add(group);
    return group;
  }

  function setLevel(level) {
    if (level === currentLevel) return;
    currentLevel = level;
    for (const [lv, g] of Object.entries(groups)) {
      g.userData.fadeTarget = lv === level ? 1 : 0;
    }
  }

  // Per-sprite visibility targets for one group: distance/readability fade,
  // then greedy screen-space declutter (bigger topic wins, smaller fades).
  function computeTargets(group, camera, viewportH) {
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
    const candidates = [];

    for (const s of group.children) {
      const u = s.userData;
      // Behind the camera?
      _v.copy(s.position).applyMatrix4(camera.matrixWorldInverse);
      if (_v.z >= 0) { u.target = 0; continue; }
      const dist = -_v.z;
      const hPx = (s.scale.y / (2 * tanHalfFov * dist)) * viewportH;

      let vis = smoothstep(READ_MIN_PX, READ_FULL_PX, hPx)
        * (1 - smoothstep(BIG_FULL_VH * viewportH, BIG_GONE_VH * viewportH, hPx));
      if (vis <= 0.01) { u.target = 0; continue; }

      _v.copy(s.position).project(camera);
      if (Math.abs(_v.x) > 1.15 || Math.abs(_v.y) > 1.15) { u.target = 0; continue; }

      const cx = _v.x * 0.5 * viewportH * camera.aspect; // px, origin center
      const cy = _v.y * 0.5 * viewportH;
      candidates.push({ u, vis, cx, cy, w: hPx * u.aspect * 0.86, h: hPx * 0.9 });
    }

    // Priority: bigger topics keep their spot; overlapping smaller ones fade.
    // An isolated topic's label always wins its spot.
    const prio = c => c.u.topicId === highlight ? Infinity : c.u.count;
    candidates.sort((a, b) => prio(b) - prio(a));
    const kept = [];
    for (const c of candidates) {
      const clash = kept.some(k =>
        Math.abs(c.cx - k.cx) < (c.w + k.w) / 2 &&
        Math.abs(c.cy - k.cy) < (c.h + k.h) / 2);
      if (clash) { c.u.target = 0; continue; }
      // With an isolation active, other labels recede to a whisper.
      c.u.target = highlight !== null && c.u.topicId !== highlight
        ? c.vis * 0.18 : c.vis;
      kept.push(c);
    }
  }

  function update(camera, viewportH, dt) {
    const kFade = Math.min(1, dt * FADE_SPEED);
    const kSprite = Math.min(1, dt * SPRITE_SPEED);

    for (const g of Object.values(groups)) {
      const gu = g.userData;
      gu.fade += (gu.fadeTarget - gu.fade) * kFade;
      if (gu.fade < 0.004 && gu.fadeTarget === 0) { g.visible = false; continue; }
      g.visible = true;

      computeTargets(g, camera, viewportH);
      for (const s of g.children) {
        const u = s.userData;
        u.o += (u.target - u.o) * kSprite;
        s.material.opacity = gu.fade * u.o * 0.95;
      }
    }
  }

  function setHighlight(topicId) {
    highlight = topicId;
  }

  return { buildLevel, setLevel, setHighlight, update, groups };
}
