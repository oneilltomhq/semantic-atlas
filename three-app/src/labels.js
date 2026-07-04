// In-scene topic labels: billboarded canvas-texture sprites at cluster
// anchors, one THREE.Group per hierarchy level. Canvas sprites (not a text
// lib) because the WebGPU renderer path is picky about third-party text.
import * as THREE from 'three/webgpu';

const MAX_CHARS = 26;      // longer labels truncate with an ellipsis
const FONT_PX = 46;        // texture resolution; world size is set via scale
const PAD = 14;            // canvas padding so the halo doesn't clip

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

  // anchors: [{topicId, label, count, position: THREE.Vector3}]
  // baseHeight: world-units text height for an average topic at this level.
  function buildLevel(level, anchors, baseHeight) {
    if (groups[level]) return groups[level];
    const group = new THREE.Group();
    group.visible = false;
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
      sprite.userData = { topicId: a.topicId, count: a.count, targetOpacity: 1 };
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
      g.visible = lv === level;
      if (lv === level) g.children.forEach(s => { s.material.opacity = 1; });
    }
  }

  function update(/* camera */) {
    // Distance fade + declutter arrive in a later milestone.
  }

  return { buildLevel, setLevel, update, groups };
}
