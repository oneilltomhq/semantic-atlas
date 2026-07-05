// In-scene topic labels: SDF text (lib3 BatchedText) at cluster anchors,
// one batch per hierarchy level. Real word-wrap (no ellipses), typographic
// tiers by topic weight, screen-edge + panel culling, greedy declutter,
// and per-member opacity fades — all billboarded app-side.
import * as THREE from 'three/webgpu';
import { BatchedText, Text } from '@oneilltom/lib3/sdf-text';

// Screen-height readability band: below MIN px fade out (unreadable); past
// GONE (relative to viewport) the finer level has taken over. Between them
// the on-screen size is CAPPED so approaching a label never fills the view.
const READ_MIN_PX = 10, READ_FULL_PX = 17;
const BIG_FULL_VH = 0.30, BIG_GONE_VH = 0.55; // uncapped-size fade band
const CAP_VH = 0.072;        // max rendered line-height fraction of viewport
const CAP_VH_BROAD = 0.095;  // the region tier may run a little larger

const FADE_SPEED = 6;    // group crossfade ~0.35s
const MEMBER_SPEED = 8;  // per-label declutter fade ~0.25s
const EDGE_PAD = 6;      // px: labels may not butt against the viewport edge
const DECLUTTER_PAD = 8; // px inflation between kept label rects

// Typographic tiers within a level, by doc-count rank.
const TIERS = [
  { cut: 0.18, scale: 1.18, opacity: 1.0, color: 0xffffff },   // headline topics
  { cut: 0.55, scale: 0.92, opacity: 0.88, color: 0xe8ecf4 },  // mid weight
  { cut: 1.01, scale: 0.72, opacity: 0.72, color: 0xc9d0dd },  // long tail
];

const HOVER_COLOR = new THREE.Color(0xbfd8ff);

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function createLabelSystem(scene) {
  const groups = {};      // level -> { batched, members, fade, fadeTarget }
  let currentLevel = null;
  let highlight = null;   // isolated topic id (legend)
  let hovered = null;     // topic id under the cursor (label rect)
  const _v = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3();

  // anchors: [{topicId, label, count, position: THREE.Vector3}]
  // baseHeight: world-units line height for an average topic at this level.
  // opts.broad: style like a map region (letterspaced uppercase).
  function buildLevel(level, anchors, baseHeight, opts = {}) {
    if (groups[level]) return groups[level];
    const broad = !!opts.broad;

    const ranked = [...anchors].sort((a, b) => b.count - a.count);
    const rank = new Map(ranked.map((a, i) => [a.topicId, i / Math.max(1, anchors.length - 1)]));

    const texts = [];
    let glyphCount = 0;
    for (const a of anchors) {
      const str = broad ? a.label.toUpperCase() : a.label;
      glyphCount += str.length + 4;
      texts.push(str);
    }

    const batched = new BatchedText(anchors.length, glyphCount, undefined, {
      outlineWidth: 0.07,
      outlineColor: 0x05060a,
      fontFamily: 'sans-serif',
    });
    batched.material.depthTest = false;
    batched.material.depthWrite = false;
    batched.renderOrder = 10;
    batched.frustumCulled = false;
    batched.visible = false;

    const members = [];
    anchors.forEach((a, i) => {
      const r = rank.get(a.topicId);
      const tier = TIERS[r <= TIERS[0].cut ? 0 : r <= TIERS[1].cut ? 1 : 2];
      const t = new Text();
      t.fontFamily = 'sans-serif'; // must match the batch atlas font, or glyphs stretch
      t.text = texts[i];
      t.fontSize = baseHeight * tier.scale * (broad ? 0.88 : 1);
      t.letterSpacing = broad ? t.fontSize * 0.12 : 0;
      t.lineHeight = 1.15;
      // Real word-wrap: labels break at word boundaries, never ellipsize.
      t.maxWidth = t.fontSize * (broad ? 8.5 : 9.5);
      t.anchorX = 'center';
      t.anchorY = 'middle';
      t.textAlign = 'center';
      t.color.set(tier.color);
      t.opacity = 0;
      const id = batched.addText(t);
      members.push({
        topicId: a.topicId, count: a.count, memberId: id, text: t,
        pos: a.position.clone(), tier, w: 1, h: 1,
        o: 0, target: 0, rect: null, sc: 1, _hoverOn: false,
      });
    });

    batched.sync();

    // Measure wrapped blocks + seed matrices so glyphs aren't at the origin.
    for (const m of members) {
      const bb = m.text.textRenderInfo?.blockBounds || [0, 0, 1, 1];
      m.w = bb[2] - bb[0];
      m.h = bb[3] - bb[1];
      _m.compose(m.pos, new THREE.Quaternion(), _s.set(1, 1, 1));
      batched.setMatrixAt(m.memberId, _m);
      batched.setOpacityAt(m.memberId, 0);
    }

    const group = { batched, members, fade: 0, fadeTarget: 0, broad, scope: null };
    groups[level] = group;
    scene.add(batched);
    return group;
  }

  function setLevel(level) {
    if (level === currentLevel) return;
    currentLevel = level;
    for (const [lv, g] of Object.entries(groups)) {
      g.fadeTarget = lv === level ? 1 : 0;
    }
  }

  // Per-member visibility for one group: readability fade + size cap, then
  // viewport/panel culling, then greedy declutter (bigger topic wins).
  // obstacles: [{x, y, w, h}] px rects (origin top-left) labels must avoid.
  function computeTargets(g, camera, vw, vh, obstacles) {
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
    const capPx = (g.broad ? CAP_VH_BROAD : CAP_VH) * vh;
    const candidates = [];

    for (const m of g.members) {
      // Drill scope: only the entered region's children may label themselves.
      if (g.scope && !g.scope.has(m.topicId)) { m.target = 0; m.rect = null; continue; }
      _v.copy(m.pos).applyMatrix4(camera.matrixWorldInverse);
      if (_v.z >= -0.01) { m.target = 0; m.rect = null; continue; }
      const dist = -_v.z;
      const pxPerWorld = vh / (2 * tanHalfFov * dist);
      // Line-height in px drives readability; tier scale is already baked in.
      const lineHPx = m.text.fontSize * 1.15 * pxPerWorld;
      m.sc = Math.min(1, capPx / Math.max(1e-3, lineHPx));

      let vis = smoothstep(READ_MIN_PX, READ_FULL_PX, lineHPx)
        * (1 - smoothstep(BIG_FULL_VH * vh, BIG_GONE_VH * vh, lineHPx))
        * m.tier.opacity;
      if (vis <= 0.015) { m.target = 0; m.rect = null; continue; }

      _v.copy(m.pos).project(camera);
      if (Math.abs(_v.x) > 1.3 || Math.abs(_v.y) > 1.3) { m.target = 0; m.rect = null; continue; }
      const sx = (_v.x * 0.5 + 0.5) * vw;
      const sy = (-_v.y * 0.5 + 0.5) * vh;
      const wPx = m.w * pxPerWorld * m.sc;
      const hPx = m.h * pxPerWorld * m.sc;
      const rect = { x: sx - wPx / 2, y: sy - hPx / 2, w: wPx, h: hPx };
      m.rect = rect;

      const isFocus = m.topicId === highlight || m.topicId === hovered;

      // Cull at viewport edges — no half-clipped billboards.
      if (rect.x < EDGE_PAD || rect.y < EDGE_PAD ||
          rect.x + rect.w > vw - EDGE_PAD || rect.y + rect.h > vh - EDGE_PAD) {
        m.target = 0; continue;
      }
      // Cull against UI panels.
      let blocked = false;
      for (const ob of obstacles) {
        if (rect.x < ob.x + ob.w && rect.x + rect.w > ob.x &&
            rect.y < ob.y + ob.h && rect.y + rect.h > ob.y) { blocked = true; break; }
      }
      if (blocked && !isFocus) { m.target = 0; continue; }

      candidates.push({ m, vis, rect });
    }

    // Greedy declutter: bigger topics keep their spot; focus label always wins.
    const prio = c => (c.m.topicId === highlight || c.m.topicId === hovered)
      ? Infinity : c.m.count;
    candidates.sort((a, b) => prio(b) - prio(a));
    const kept = [];
    for (const c of candidates) {
      const r = c.rect;
      const clash = kept.some(k =>
        r.x < k.x + k.w + DECLUTTER_PAD && r.x + r.w + DECLUTTER_PAD > k.x &&
        r.y < k.y + k.h + DECLUTTER_PAD && r.y + r.h + DECLUTTER_PAD > k.y);
      if (clash) { c.m.target = 0; continue; }
      // With an isolation active, other labels recede to a whisper.
      c.m.target = highlight !== null && c.m.topicId !== highlight
        ? c.vis * 0.15 : c.vis;
      kept.push(c.rect);
    }
    for (const c of candidates) if (c.m.target === 0) c.m.rect = null;
  }

  // camera, size {w,h} in px, dt seconds, obstacles: px rects of UI panels.
  function update(camera, size, dt, obstacles = []) {
    const kFade = Math.min(1, dt * FADE_SPEED);
    const kMember = Math.min(1, dt * MEMBER_SPEED);

    for (const g of Object.values(groups)) {
      g.fade += (g.fadeTarget - g.fade) * kFade;
      if (g.fade < 0.004 && g.fadeTarget === 0) { g.batched.visible = false; continue; }
      g.batched.visible = true;

      computeTargets(g, camera, size.w, size.h, obstacles);
      for (const m of g.members) {
        m.o += (m.target - m.o) * kMember;
        const op = g.fade * m.o * 0.96;
        if (op < 0.004) {
          if (m.text.opacity !== 0) m.text.opacity = 0;
          continue;
        }
        m.text.opacity = op;
        // Billboard: face the camera, capped screen size via matrix scale.
        _m.compose(_p.copy(m.pos), camera.quaternion, _s.set(m.sc, m.sc, m.sc));
        g.batched.setMatrixAt(m.memberId, _m);

        const isHover = m.topicId === hovered;
        if (isHover !== m._hoverOn) {
          m._hoverOn = isHover;
          g.batched.setColorAt(m.memberId,
            isHover ? HOVER_COLOR : new THREE.Color(m.tier.color));
        }
      }
    }
  }

  // Topmost visible label under a px point (current level only) — used for
  // label hover/click without raycasting.
  function labelAt(x, y) {
    const g = groups[currentLevel];
    if (!g || g.fade < 0.3) return null;
    let best = null;
    for (const m of g.members) {
      if (!m.rect || m.o < 0.25) continue;
      if (g.scope && !g.scope.has(m.topicId)) continue;
      const r = m.rect;
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        if (!best || m.count > best.count) best = m;
      }
    }
    return best ? { topicId: best.topicId, count: best.count } : null;
  }

  function setHighlight(topicId) { highlight = topicId; }
  function setHover(topicId) { hovered = topicId; }
  // Restrict a level's labels to a Set of topic ids (null = all). Scope lives
  // on the group, so a level fading out keeps its old scope while it goes.
  function setScope(level, topicIdSet) {
    if (groups[level]) groups[level].scope = topicIdSet || null;
  }

  return { buildLevel, setLevel, setHighlight, setHover, setScope, labelAt, update, groups };
}
