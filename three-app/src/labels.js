// In-scene topic labels: SDF text (lib3 BatchedText) at cluster anchors,
// one batch per hierarchy level. Real word-wrap (no ellipses), typographic
// tiers by topic weight, screen-edge + panel culling, greedy declutter,
// and per-member opacity fades — all billboarded app-side.
import * as THREE from 'three/webgpu';
import { BatchedText, Text } from '@oneilltom/lib3/sdf-text';

// Space Grotesk — grotesque sans with a cartographic/technical flavour that
// suits map labels. Self-hosted via @font-face in index.html.
const LABEL_FONT = 'Space Grotesk';

// The atlas rasterizes each glyph on first use and caches it, so the webfont
// MUST be resident before any label renders — otherwise the atlas bakes the
// system-font fallback and never refreshes. Await this before buildLevel().
export function ensureLabelFont() {
  if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  // Trigger load at a representative size, then wait for the whole set to settle.
  document.fonts.load(`1em "${LABEL_FONT}"`);
  document.fonts.load(`700 1em "${LABEL_FONT}"`);
  return document.fonts.ready;
}

// Screen-height readability band: below MIN px fade out (unreadable); past
// GONE (relative to viewport) the finer level has taken over. Between them
// the on-screen size is CAPPED so approaching a label never fills the view.
const READ_MIN_PX = 10, READ_FULL_PX = 17;
const BIG_FULL_VH = 0.30, BIG_GONE_VH = 0.55; // uncapped-size fade band
const CAP_VH = 0.072;        // max rendered line-height fraction of viewport
const CAP_VH_BROAD = 0.082;  // the region tier may run a little larger
const BROAD_CLASH_DIM = 0.22; // pinned region name losing a clash dims to this

const FADE_SPEED = 6;      // group fade-in ~0.35s
const FADE_OUT_SPEED = 14; // outgoing level exits fast (~0.15s)
const GATE = 0.14;         // incoming level holds until outgoing fade drops here:
                           // levels hand off instead of double-striking in place
const MEMBER_SPEED = 8;  // per-label declutter fade ~0.25s
const CLIP_SPEED = 26;   // edge-clipped labels die fast — never linger half-cut
const EDGE_PAD = 6;      // px: labels may not butt against the viewport edge
const DECLUTTER_PAD = 8; // px inflation between kept label rects
const MAX_NUDGE_PX = 170; // farthest a colliding label may move from its anchor

// Typographic tiers within a level, by doc-count rank.
const TIERS = [
  { cut: 0.18, scale: 1.18, opacity: 1.0, color: 0xffffff },   // headline topics
  { cut: 0.55, scale: 0.92, opacity: 0.88, color: 0xe8ecf4 },  // mid weight
  { cut: 1.01, scale: 0.72, opacity: 0.72, color: 0xc9d0dd },  // long tail
];

const HOVER_COLOR = new THREE.Color(0xbfd8ff);
const WHITE = new THREE.Color(0xffffff);

// Scrim: a soft radial darkening behind each label so points don't strike
// through the glyphs. Reads as local fog, not a UI plate — the gradient has
// no edge. Opacity rides the label's own fade.
const SCRIM_MAX = 0.78;
const SCRIM_W = 1.4, SCRIM_H = 2.2; // margin around the text block
// Alpha-only gradient (color lives on the material): a color texture here
// gets gamma-lifted on output and near-black turns into a grey glow.
let _scrimTexture = null;
function scrimTexture() {
  if (_scrimTexture) return _scrimTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, 128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.55)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  _scrimTexture = new THREE.CanvasTexture(c);
  return _scrimTexture;
}
const _scrimGeom = new THREE.PlaneGeometry(1, 1);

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
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();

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
      fontFamily: LABEL_FONT,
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
      t.fontFamily = LABEL_FONT; // must match the batch atlas font, or glyphs stretch
      t.text = texts[i];
      t.fontSize = baseHeight * tier.scale * (broad ? 0.88 : 1);
      t.letterSpacing = broad ? t.fontSize * 0.12 : 0;
      t.lineHeight = 1.15;
      // Real word-wrap: labels break at word boundaries, never ellipsize.
      t.maxWidth = t.fontSize * (broad ? 8.5 : 9.5);
      t.anchorX = 'center';
      t.anchorY = 'middle';
      t.textAlign = 'center';
      // Attribution: the label wears its region's hue (lifted toward white
      // for readability) — the same hue its points and legend chip carry.
      const baseColor = a.color
        ? new THREE.Color().copy(a.color).lerp(WHITE, 0.55)
        : new THREE.Color(tier.color);
      t.color.copy(baseColor);
      t.opacity = 0;
      const id = batched.addText(t);
      members.push({
        topicId: a.topicId, count: a.count, memberId: id, text: t,
        pos: a.position.clone(), tier, baseColor, w: 1, h: 1,
        o: 0, target: 0, rect: null, sc: 1, _hoverOn: false, clipped: false,
        offT: { x: 0, y: 0 }, offX: 0, offY: 0, pxw: 1,
      });
    });

    batched.sync();

    // Measure wrapped blocks + seed matrices so glyphs aren't at the origin.
    const scrims = new THREE.Group();
    scrims.visible = false;
    for (const m of members) {
      const bb = m.text.textRenderInfo?.blockBounds || [0, 0, 1, 1];
      m.w = bb[2] - bb[0];
      m.h = bb[3] - bb[1];
      _m.compose(m.pos, new THREE.Quaternion(), _s.set(1, 1, 1));
      batched.setMatrixAt(m.memberId, _m);
      batched.setOpacityAt(m.memberId, 0);

      const mat = new THREE.MeshBasicMaterial({
        color: 0x05060a, alphaMap: scrimTexture(), transparent: true,
        opacity: 0, depthTest: false, depthWrite: false,
      });
      m.scrim = new THREE.Mesh(_scrimGeom, mat);
      m.scrim.renderOrder = 9; // under the text (10), over the points
      m.scrim.frustumCulled = false;
      m.scrim.matrixAutoUpdate = false;
      m.scrim.visible = false;
      scrims.add(m.scrim);
    }

    const group = { batched, members, scrims, fade: 0, fadeTarget: 0, broad, scope: null };
    groups[level] = group;
    scene.add(batched);
    scene.add(scrims);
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
      if (Math.abs(_v.x) > 1.3 || Math.abs(_v.y) > 1.3) {
        m.target = 0; m.rect = null; m.clipped = true; continue;
      }
      const sx = (_v.x * 0.5 + 0.5) * vw;
      const sy = (-_v.y * 0.5 + 0.5) * vh;
      const wPx = m.w * pxPerWorld * m.sc;
      const hPx = m.h * pxPerWorld * m.sc;
      m.pxw = pxPerWorld;

      candidates.push({ m, vis, base: { x: sx - wPx / 2, y: sy - hPx / 2, w: wPx, h: hPx } });
    }

    // Greedy declutter with placement search: bigger topics place first, but
    // a collision NUDGES a label (smallest displacement first) instead of
    // deleting it — a map moves a colliding name, it doesn't erase the city.
    // Deletion is the last resort.
    const prio = c => (c.m.topicId === highlight || c.m.topicId === hovered)
      ? Infinity : c.m.count;
    candidates.sort((a, b) => prio(b) - prio(a));
    const kept = [];
    const fits = (r, ignoreObstacles) => {
      if (r.x < EDGE_PAD || r.y < EDGE_PAD ||
          r.x + r.w > vw - EDGE_PAD || r.y + r.h > vh - EDGE_PAD) return false;
      if (!ignoreObstacles) {
        for (const ob of obstacles) {
          if (r.x < ob.x + ob.w && r.x + r.w > ob.x &&
              r.y < ob.y + ob.h && r.y + r.h > ob.y) return false;
        }
      }
      return !kept.some(k =>
        r.x < k.x + k.w + DECLUTTER_PAD && r.x + r.w + DECLUTTER_PAD > k.x &&
        r.y < k.y + k.h + DECLUTTER_PAD && r.y + r.h + DECLUTTER_PAD > k.y);
    };
    for (const c of candidates) {
      const m = c.m, b = c.base;
      const isFocus = m.topicId === highlight || m.topicId === hovered;
      const receded = highlight !== null && m.topicId !== highlight;

      if (g.broad) {
        // Region names are PINNED: they never dodge each other, because a
        // name that darts away from its cluster loses the one thing it's
        // for — saying which data it belongs to. On a clash the smaller
        // region dims under the winner instead; the orbit untangles them.
        const inView = b.x >= EDGE_PAD && b.y >= EDGE_PAD &&
          b.x + b.w <= vw - EDGE_PAD && b.y + b.h <= vh - EDGE_PAD;
        if (!inView) { m.clipped = true; m.target = 0; m.rect = null; continue; }
        m.clipped = false;
        m.offT = { x: 0, y: 0 };
        const r = { x: b.x, y: b.y, w: b.w, h: b.h };
        m.rect = r;
        const clash = !fits(r, isFocus);
        m.target = (receded ? c.vis * 0.15 : c.vis)
          * (clash && !isFocus ? BROAD_CLASH_DIM : 1);
        if (!clash) kept.push(r);
        continue;
      }

      const nudges = [
        { x: 0, y: 0 },
        m.offT, // last frame's spot: stability beats the ideal position
        { x: 0, y: -b.h * 0.8 }, { x: 0, y: b.h * 0.8 },
        { x: -b.w * 0.6, y: 0 }, { x: b.w * 0.6, y: 0 },
        { x: 0, y: -b.h * 1.4 }, { x: 0, y: b.h * 1.4 },
        { x: -b.w * 0.55, y: -b.h * 0.8 }, { x: b.w * 0.55, y: -b.h * 0.8 },
        { x: -b.w * 0.55, y: b.h * 0.8 }, { x: b.w * 0.55, y: b.h * 0.8 },
      ];
      let placed = null;
      for (const n of nudges) {
        if (Math.abs(n.x) > MAX_NUDGE_PX || Math.abs(n.y) > MAX_NUDGE_PX) continue;
        const r = { x: b.x + n.x, y: b.y + n.y, w: b.w, h: b.h };
        if (fits(r, isFocus)) { placed = { r, n }; break; }
      }
      if (!placed) {
        // Edge-clipped even at home? Flag for the fast fade — a slow decay
        // renders visibly cut glyphs.
        m.clipped = b.x < EDGE_PAD || b.y < EDGE_PAD ||
          b.x + b.w > vw - EDGE_PAD || b.y + b.h > vh - EDGE_PAD;
        m.target = 0; m.rect = null; continue;
      }
      m.clipped = false;
      m.offT = placed.n;
      m.rect = placed.r;
      // With an isolation active, other labels recede to a whisper.
      m.target = receded ? c.vis * 0.15 : c.vis;
      kept.push(placed.r);
    }
  }

  // camera, size {w,h} in px, dt seconds, obstacles: px rects of UI panels.
  function update(camera, size, dt, obstacles = []) {
    const kIn = Math.min(1, dt * FADE_SPEED);
    const kOut = Math.min(1, dt * FADE_OUT_SPEED);
    const kMember = Math.min(1, dt * MEMBER_SPEED);
    const kClip = Math.min(1, dt * CLIP_SPEED);

    // Handoff, not crossfade: outgoing levels exit fast, the incoming level
    // holds at its current fade until they're nearly gone. Two levels never
    // render on top of each other at strength — that read as a bug.
    let outgoing = 0;
    for (const g of Object.values(groups)) {
      if (g.fadeTarget === 0) outgoing = Math.max(outgoing, g.fade);
    }

    for (const g of Object.values(groups)) {
      if (g.fadeTarget === 0) g.fade += (0 - g.fade) * kOut;
      else if (outgoing < GATE) g.fade += (1 - g.fade) * kIn;
      if (g.fade < 0.004 && g.fadeTarget === 0) {
        g.batched.visible = false;
        g.scrims.visible = false;
        continue;
      }
      g.batched.visible = true;
      g.scrims.visible = true;

      computeTargets(g, camera, size.w, size.h, obstacles);
      for (const m of g.members) {
        m.o += (m.target - m.o) * (m.clipped ? kClip : kMember);
        const op = g.fade * m.o * 0.96;
        if (op < 0.004) {
          if (m.text.opacity !== 0) m.text.opacity = 0;
          m.scrim.visible = false;
          // Re-enter at the placed spot, don't glide in from a stale one.
          m.offX = m.offT.x; m.offY = m.offT.y;
          continue;
        }
        m.text.opacity = op;
        // Declutter nudge, smoothed: labels glide between spots, never pop.
        m.offX += (m.offT.x - m.offX) * kMember;
        m.offY += (m.offT.y - m.offY) * kMember;
        _p.copy(m.pos);
        if (m.offX !== 0 || m.offY !== 0) {
          const wpp = 1 / m.pxw; // px -> world at this label's depth
          _right.setFromMatrixColumn(camera.matrixWorld, 0);
          _up.setFromMatrixColumn(camera.matrixWorld, 1);
          _p.addScaledVector(_right, m.offX * wpp)
            .addScaledVector(_up, -m.offY * wpp);
        }
        // Billboard: face the camera, capped screen size via matrix scale.
        _m.compose(_p, camera.quaternion, _s.set(m.sc, m.sc, m.sc));
        g.batched.setMatrixAt(m.memberId, _m);

        // Scrim rides the label: same pose, padded to the text block.
        m.scrim.visible = true;
        m.scrim.material.opacity = op * SCRIM_MAX;
        _m.compose(_p, camera.quaternion,
          _s.set(m.w * SCRIM_W * m.sc, m.h * SCRIM_H * m.sc, 1));
        m.scrim.matrix.copy(_m);

        const isHover = m.topicId === hovered;
        if (isHover !== m._hoverOn) {
          m._hoverOn = isHover;
          g.batched.setColorAt(m.memberId, isHover ? HOVER_COLOR : m.baseColor);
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
