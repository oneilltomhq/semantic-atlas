import * as THREE from 'three/webgpu';
import CameraControls from 'camera-controls';
import { instancedBufferAttribute, uniform, uv, vec4, smoothstep, float, positionView, clamp } from 'three/tsl';
import { createLabelSystem, ensureLabelFont } from './labels.js';

CameraControls.install({ THREE }); // three/webgpu re-exports the core classes it needs

const BASE_SIZE = 0.15;      // world size of a point at rest
const SELECTED_SIZE = 0.26;  // isolated-topic points swell for easier clicking
const BASE_SMOOTH = 0.25;    // camera-controls smoothTime for free control
const FLY_SMOOTH = 0.6;      // slower smoothTime during setLookAt flights (~1s feel)
const TIER_DIST_RATIO = 0.62;     // each finer root tier frames this much closer
const ROOT_TIER_MAX = 1;          // root shows overview tiers only: the camera
                                  // never enters the cloud without a subject —
                                  // finer levels exist only inside a drill scope
const IDLE_AZIMUTH_SPEED = 0.055; // rad/s idle orbit — one lap every ~2 minutes
const IDLE_POLAR_AMP = 0.06;      // slow vertical breathing riding the lap
const IDLE_POLAR_SPEED = 0.11;    // rad/s phase speed of the breathing
const WHEEL_STEP = 100;           // accumulated deltaY per discrete nav step
const WHEEL_COOLDOWN_MS = 500;    // min gap between steps: one flick, one rung

let scene, camera, renderer, controls;
let pointsMesh = null;   // THREE.Sprite rendering all docs as instanced quads
let posAttr, colAttr, sizAttr; // instanced attributes (buffer order = docOrder)
let uPointOpacity, uPxScale;
let labelSystem = null;
let hoveredIndex = -1;

// Data
let positions = [];      // {id, x, y, z}[]
let cards = {};          // id -> {title, card_text, source}
let topicLevels = null;  // {ids, levels, level_order}
let topicLabels = null;  // {level: {topicId: label}}
let currentLevel = 'leaf';
let colorMode = 'topic'; // 'topic' (gamut spatial hues) | 'time'
let selectedTopic = null; // topic id isolated via legend click, or null
let spatialColorCache = {}; // level -> {topicId: THREE.Color}, gamut-style hues
let docOrder = [];       // buffer index -> doc index, sorted by updated_at
let docTimes = [];       // doc index -> epoch seconds (0 if unknown)
let timeMin = 0, timeMax = 1;
let playback = { active: false, start: 0, durationMs: 20000 };
// Cinematic camera: elliptical orbit with a slow vertical bob ('r' to toggle).
let cine = { active: false, theta: 0, a: 30, b: 22, y0: 0, bob: 4, speed: 0.12, last: 0 };
// Semantic zoom is DISCRETE: the wheel steps the tier ladder (and drills),
// each rung is a shot with its own framing distance, and the level is a
// function of navigation state — never of raw camera distance — so labels
// and framing cannot drift out of sync. `home` is the root shot.
let zoom = { ladder: [], tier: 0, pinned: false, home: null, tierDist: [] };
// Click-drill navigation: drilling ENTERS a region. Each crumb is a full
// scope: the region's member docs, the finer level where it genuinely forks
// (tier-skipping past non-forks), the child topics allowed to label
// themselves, and the camera framing. Empty = root ("All", global behavior).
let crumbs = [];
let hoverTopic = null;   // topic under the cursor via its label rect
// Camera fly (label click / breadcrumb): the transition itself is a
// camera-controls setLookAt; this state just tracks the in-flight tier swap
// and lets a user grab cut the flight short honestly.
let fly = { active: false, t0: 0, pendingTier: null };
let uPointBoost;         // points swell as the camera closes in
let dragOrigin = { x: 0, y: 0 }; // suppress click-drill after a drag

const NOISE_COLOR = 0x333333;
const WHITE = new THREE.Color(0xffffff);

async function loadData() {
  const [posRes, levelsRes, labelsRes, cardsRes] = await Promise.all([
    fetch('/data/umap_3d.jsonl'),
    fetch('/data/topic_levels.json'),
    fetch('/data/topic_labels.json'),
    fetch('/data/cards_v2.jsonl'),
  ]);

  // Parse positions
  const posText = await posRes.text();
  positions = posText.trim().split('\n').map(line => JSON.parse(line));

  // Parse topic levels
  topicLevels = await levelsRes.json();

  // Parse topic labels
  topicLabels = await labelsRes.json();

  // Parse cards into lookup
  const cardsText = await cardsRes.text();
  cardsText.trim().split('\n').forEach(line => {
    const c = JSON.parse(line);
    cards[c.id] = c;
  });

  // Pick an initial granularity from whatever levels this dataset actually has.
  // (Levels >= the leaf topic count are skipped by the pipeline, so e.g. a small
  // dataset may have no '50' level. Choose the available level closest to ~50.)
  currentLevel = pickDefaultLevel(topicLevels.level_order, 50);

  // Timestamps per doc (aligned with positions/topicLevels order), and a
  // chronological ordering so the GPU buffer can be laid out oldest-first —
  // that makes playback a plain setDrawRange sweep.
  docTimes = positions.map(p => cards[p.id]?.updated_at || 0);
  const known = docTimes.filter(t => t > 0);
  timeMin = known.length ? Math.min(...known) : 0;
  timeMax = known.length ? Math.max(...known) : 1;
  docOrder = positions.map((_, i) => i)
    .sort((a, b) => (docTimes[a] || timeMin) - (docTimes[b] || timeMin));
}

function pickDefaultLevel(levelOrder, target) {
  const numeric = levelOrder.filter(l => l !== 'leaf').map(Number);
  if (numeric.length === 0) return 'leaf';
  return String(numeric.reduce((a, b) =>
    Math.abs(b - target) < Math.abs(a - target) ? b : a));
}

function getTopicForDoc(docIndex) {
  return topicLevels.levels[currentLevel][docIndex];
}

// Gamut-style spatial colors: hue = azimuth of the topic centroid around the
// cloud center, lightness = centroid height. Semantically-near topics land on
// near hues, so color flows coherently across the space.
function getSpatialColors(level = currentLevel) {
  if (spatialColorCache[level]) return spatialColorCache[level];

  const assignments = topicLevels.levels[level];
  const sums = {};
  let cx = 0, cy = 0, cz = 0;
  positions.forEach((p, i) => {
    cx += p.x; cy += p.y; cz += p.z;
    const t = assignments[i];
    if (t === -1) return;
    const s = sums[t] || (sums[t] = [0, 0, 0, 0]);
    s[0] += p.x; s[1] += p.y; s[2] += p.z; s[3]++;
  });
  cx /= positions.length; cy /= positions.length; cz /= positions.length;

  const centroids = Object.entries(sums).map(([t, s]) =>
    [t, s[0] / s[3] - cx, s[1] / s[3] - cy, s[2] / s[3] - cz]);
  const maxY = Math.max(...centroids.map(c => Math.abs(c[2])), 1e-6);

  const colors = {};
  centroids.forEach(([t, x, y, z]) => {
    const hue = (Math.atan2(z, x) / (2 * Math.PI) + 1) % 1;
    const light = 0.5 + 0.2 * (y / maxY);
    colors[t] = new THREE.Color().setHSL(hue, 0.72, light);
  });
  spatialColorCache[level] = colors;
  return colors;
}

// Cool deep blue (oldest) -> cyan -> warm yellow (newest); reads well on the dark bg.
const TIME_STOPS = [new THREE.Color(0x1a3a8f), new THREE.Color(0x2dd4bf), new THREE.Color(0xfde047)];

function getColorForTime(epoch, target) {
  const span = timeMax - timeMin || 1;
  const t = Math.min(1, Math.max(0, ((epoch || timeMin) - timeMin) / span));
  const seg = t < 0.5 ? 0 : 1;
  const local = (t - seg * 0.5) * 2;
  return target.lerpColors(TIME_STOPS[seg], TIME_STOPS[seg + 1], local);
}

function getLabelForTopic(topicId) {
  if (topicId === -1) return 'Unclustered';
  const labels = topicLabels[currentLevel];
  return labels?.[topicId] || `Topic ${topicId}`;
}

function getTopicCount() {
  const scope = currentScope();
  if (scope && scope.childLevel === currentLevel) return scope.childTopics.size;
  const topics = new Set(topicLevels.levels[currentLevel]);
  topics.delete(-1);
  return topics.size;
}

async function init() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0a0f);

  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
  camera.position.set(0, 0, 30);

  renderer = new THREE.WebGPURenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  document.getElementById('app').appendChild(renderer.domElement);

  await renderer.init();

  // The camera is a shot machine, not a free camera. Drag orbits around the
  // current subject (rebasing the idle orbit), the wheel steps the level /
  // drill ladder discretely (see onWheel), and dolly/truck don't exist —
  // distance and target are owned by shot flights, so the camera is always
  // looking at the data at a framing some state chose on purpose.
  controls = new CameraControls(camera, renderer.domElement);
  controls.smoothTime = BASE_SMOOTH;
  controls.draggingSmoothTime = 0.1;
  controls.azimuthRotateSpeed = 0.55;
  controls.polarRotateSpeed = 0.55;
  controls.mouseButtons.wheel = CameraControls.ACTION.NONE;
  controls.mouseButtons.middle = CameraControls.ACTION.NONE;
  controls.mouseButtons.right = CameraControls.ACTION.NONE;
  controls.touches.two = CameraControls.ACTION.NONE;
  controls.touches.three = CameraControls.ACTION.NONE;
  // Keep the camera off the poles: a grab during a setLookAt flight composes
  // drag deltas with the in-flight spherical goal and can otherwise park the
  // camera at polar 0 — which also degenerates the cinematic orbit's radius.
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = Math.PI - 0.15;

  window.addEventListener('resize', onResize);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
  renderer.domElement.addEventListener('mousemove', onMouseMove);
  renderer.domElement.addEventListener('click', onClick);
  renderer.domElement.addEventListener('dblclick', onDblClick);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
      cine.active ? stopCinematic() : startCinematic();
    }
    if (e.key === 'Escape') onEscape();
  });
  // Grabbing the mouse hands the camera back to the user (camera-controls
  // lets the drag take over the in-flight transition natively; we just settle
  // the pending tier). Wheel doesn't emit controlstart, so keep pointerdown too.
  controls.addEventListener('controlstart', () => { stopCinematic(); cancelFly(); });
  renderer.domElement.addEventListener('pointerdown', (e) => {
    stopCinematic();
    cancelFly();
    dragOrigin.x = e.clientX; dragOrigin.y = e.clientY;
  });
}

// Docs render as instanced sprite quads (PointsNodeMaterial). THREE.Points is
// a dead end here: WebGPU rasterizes point primitives at a fixed 1px, so
// size/sizeNode are silently ignored — the "clusters feel like dust" bug.
function createPoints() {
  // Clear existing
  if (pointsMesh) {
    scene.remove(pointsMesh);
    pointsMesh.material.dispose();
  }

  const count = positions.length;

  // Positions
  const posArray = new Float32Array(count * 3);

  // Find bounds to center the visualization
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  
  positions.forEach(p => {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  });

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const centerZ = (minZ + maxZ) / 2;
  const range = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const scale = 20 / range;

  // Buffer is laid out oldest-first (docOrder), so playback is a draw-range sweep.
  docOrder.forEach((docIdx, i) => {
    const p = positions[docIdx];
    posArray[i * 3] = (p.x - centerX) * scale;
    posArray[i * 3 + 1] = (p.y - centerY) * scale;
    posArray[i * 3 + 2] = (p.z - centerZ) * scale;
  });

  posAttr = new THREE.InstancedBufferAttribute(posArray, 3);

  // Colors
  const colorArray = new Float32Array(count * 3);
  updateColors(colorArray);
  colAttr = new THREE.InstancedBufferAttribute(colorArray, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  // Per-point size, so an isolated topic can swell above the rest.
  const sizeArray = new Float32Array(count);
  sizAttr = new THREE.InstancedBufferAttribute(sizeArray, 1);
  updateSizes(sizeArray);

  const material = new THREE.PointsNodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  material.positionNode = instancedBufferAttribute(posAttr);
  // Manual, px-clamped size attenuation: world size projected to CSS px via
  // uPxScale (= viewportH / 2tan(fov/2)), then clamped so points read as
  // fine grain far away but never balloon into blobs up close. The proximity
  // boost gives interiors presence in the mid range.
  uPointBoost = uniform(1);
  uPointOpacity = uniform(0.85);
  uPxScale = uniform(1);
  material.sizeAttenuation = false; // sizeNode is CSS px
  material.sizeNode = clamp(
    instancedBufferAttribute(sizAttr).mul(uPointBoost).mul(uPxScale)
      .div(positionView.z.negate()),
    1.3, 7.5);
  // Round dot with a soft rim instead of a hard square quad.
  const d = uv().distance(0.5);
  const disc = float(1).sub(smoothstep(0.36, 0.5, d));
  material.colorNode = vec4(instancedBufferAttribute(colAttr), disc.mul(uPointOpacity));

  pointsMesh = new THREE.Sprite(material);
  pointsMesh.count = count;
  pointsMesh.frustumCulled = false;
  scene.add(pointsMesh);
}

// Point-color morph: level/mode/selection changes lerp instead of snapping.
let colorAnim = { active: false, start: 0, duration: 450, from: null, to: null };

function transitionColors(duration = 450) {
  const attr = colAttr;
  if (!colorAnim.from) {
    colorAnim.from = new Float32Array(attr.array.length);
    colorAnim.to = new Float32Array(attr.array.length);
  }
  colorAnim.from.set(attr.array); // works mid-animation too: start from what's on screen
  computeColors(colorAnim.to);
  colorAnim.start = performance.now();
  colorAnim.duration = duration;
  colorAnim.active = true;
}

function tickColorAnim() {
  if (!colorAnim.active) return;
  const t = Math.min(1, (performance.now() - colorAnim.start) / colorAnim.duration);
  const e = t * t * (3 - 2 * t); // smoothstep
  const arr = colAttr.array;
  const { from, to } = colorAnim;
  for (let i = 0; i < arr.length; i++) arr[i] = from[i] + (to[i] - from[i]) * e;
  colAttr.needsUpdate = true;
  if (t >= 1) colorAnim.active = false;
}

function computeColors(colorArray) {
  const count = positions.length;
  const scope = currentScope();

  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const docIdx = docOrder[i];
    if (colorMode === 'time') {
      // Undated docs render grey rather than masquerading as the oldest.
      if (docTimes[docIdx] > 0) getColorForTime(docTimes[docIdx], color);
      else color.set(NOISE_COLOR);
    } else {
      const spatial = getSpatialColors()[getTopicForDoc(docIdx)];
      if (spatial) color.copy(spatial);
      else color.set(NOISE_COLOR);
    }
    // Drilled scope: everything outside the entered region recedes hard.
    // Selection/hover effects only apply within the scope.
    if (scope && !scope.docSet.has(docIdx)) {
      color.multiplyScalar(0.07);
    } else {
      // Legend selection dims everything outside the chosen topic.
      if (selectedTopic !== null && getTopicForDoc(docIdx) !== selectedTopic) {
        color.multiplyScalar(0.12);
      }
      // Label hover: members glow toward white, the rest recede.
      if (hoverTopic !== null) {
        if (getTopicForDoc(docIdx) === hoverTopic) color.lerp(WHITE, 0.35);
        else color.multiplyScalar(0.45);
      }
    }
    colorArray[i * 3] = color.r;
    colorArray[i * 3 + 1] = color.g;
    colorArray[i * 3 + 2] = color.b;
  }
}

function updateColors(colorArray) {
  if (colorArray) {
    computeColors(colorArray); // initial buffer fill
    return;
  }
  colorAnim.active = false;
  computeColors(colAttr.array);
  colAttr.needsUpdate = true;
}

function updateSizes(sizeArray) {
  if (!sizeArray) {
    if (!pointsMesh) return;
    sizeArray = sizAttr.array;
  }
  const count = positions.length;
  const scope = currentScope();
  for (let i = 0; i < count; i++) {
    const docIdx = docOrder[i];
    // Outside the drilled region points also shrink: dense sprite overlap
    // accumulates alpha, so color dimming alone reads too bright.
    if (scope && !scope.docSet.has(docIdx)) {
      sizeArray[i] = BASE_SIZE * 0.5;
      continue;
    }
    const isSelected =
      selectedTopic !== null && getTopicForDoc(docIdx) === selectedTopic;
    sizeArray[i] = isSelected ? SELECTED_SIZE : BASE_SIZE;
  }
  if (sizAttr) sizAttr.needsUpdate = true;
}

// Label anchor per topic: centroid of member points, snapped to the member
// point nearest the centroid so the anchor never floats in empty space
// between lobes of a non-convex cluster.
function computeLabelAnchors(level) {
  const assign = topicLevels.levels[level];
  const pos = posAttr.array;
  const acc = {}; // topicId -> [sumX, sumY, sumZ, n]
  for (let i = 0; i < docOrder.length; i++) {
    const t = assign[docOrder[i]];
    if (t === -1) continue;
    const s = acc[t] || (acc[t] = [0, 0, 0, 0]);
    s[0] += pos[i * 3]; s[1] += pos[i * 3 + 1]; s[2] += pos[i * 3 + 2]; s[3]++;
  }

  const labels = topicLabels[level] || {};
  const colors = getSpatialColors(level);
  return Object.entries(acc).map(([tStr, s]) => {
    const t = Number(tStr);
    const cx = s[0] / s[3], cy = s[1] / s[3], cz = s[2] / s[3];
    let bx = cx, by = cy, bz = cz, bestD = Infinity;
    for (let i = 0; i < docOrder.length; i++) {
      if (assign[docOrder[i]] !== t) continue;
      const dx = pos[i * 3] - cx, dy = pos[i * 3 + 1] - cy, dz = pos[i * 3 + 2] - cz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; bx = pos[i * 3]; by = pos[i * 3 + 1]; bz = pos[i * 3 + 2]; }
    }
    return {
      topicId: t,
      label: labels[t] || `Topic ${t}`,
      count: s[3],
      color: colors[t] || null,
      position: new THREE.Vector3(bx, by, bz),
    };
  });
}

// Build the zoom ladder (broad -> fine) from whatever levels this dataset
// has (roughly 10 / 20 / 50 topics, then leaf), give every rung a shot
// distance derived from the data's own bounds, and open on the widest rung.
function setupSemanticZoom() {
  const numeric = topicLevels.level_order.filter(l => l !== 'leaf');
  const ladder = [];
  for (const target of [10, 22, 45]) {
    const lv = pickDefaultLevel(numeric, target);
    if (lv !== 'leaf' && !ladder.includes(lv)) ladder.push(lv);
  }
  ladder.push('leaf');
  zoom.ladder = ladder;

  const b = layoutBounds();
  zoom.home = { center: b.center, dist: fitDist(b.radius, 48) };
  zoom.tierDist = ladder.map((_, t) =>
    Math.max(6.5, zoom.home.dist * Math.pow(TIER_DIST_RATIO, t)));

  zoom.tier = 0;
  onLevelChange(ladder[0]);
  const eye = b.center.clone()
    .addScaledVector(new THREE.Vector3(0, 0.22, 1).normalize(), zoom.home.dist);
  controls.setLookAt(eye.x, eye.y, eye.z, b.center.x, b.center.y, b.center.z, false);
}

// The wheel is discrete navigation, not a dolly: scroll down = one rung
// deeper (next root tier, else drill into the hovered region), scroll up =
// one rung out. An accumulator turns flicks into steps; the cooldown makes
// one flick mean one rung even on fast trackpads.
let wheelNav = { acc: 0, lastAt: 0, lockUntil: 0 };

function onWheel(e) {
  e.preventDefault();
  const now = performance.now();
  if (now - wheelNav.lastAt > 250) wheelNav.acc = 0; // stale partial flick
  wheelNav.lastAt = now;
  if (now < wheelNav.lockUntil) return;
  wheelNav.acc += e.deltaY;
  if (Math.abs(wheelNav.acc) < WHEEL_STEP) return;
  const deeper = wheelNav.acc < 0;
  wheelNav.acc = 0;
  wheelNav.lockUntil = now + WHEEL_COOLDOWN_MS;
  if (deeper) stepDeeper(); else stepOut();
}

// What a "go deeper" step should enter: a hovered label wins, else the
// topic of a hovered point.
function hoverDrillTarget() {
  if (hoverTopic !== null) return hoverTopic;
  if (hoveredIndex >= 0) return getTopicForDoc(hoveredIndex);
  return null;
}

function stepDeeper() {
  stopCinematic();
  if (crumbs.length === 0 && zoom.tier < ROOT_TIER_MAX) {
    setShotTier(zoom.tier + 1);
    return;
  }
  // Past the overview tiers, deeper ALWAYS means narrower: drill into the
  // hovered region (or do nothing) — never descend into the whole cloud.
  const t = hoverDrillTarget();
  if (t !== null && t !== -1) drillInto(t);
}

function stepOut() {
  stopCinematic();
  upOneLevel();
}

// A root tier change is a shot: swap the level now (the label gate sequences
// the handoff) and fly to that rung's framing of the whole cloud.
function setShotTier(t) {
  t = Math.max(0, Math.min(ROOT_TIER_MAX, t));
  if (t === zoom.tier) return;
  setTier(t);
  flyTo(zoom.home.center, zoom.tierDist[t], null);
}

// The camera never sits still: a perpetual slow orbit around the current
// subject, fed THROUGH camera-controls as per-frame goal deltas — a drag
// composes with it (rebases the lap) instead of killing it, and the orbit
// carries on from wherever the user lets go. Flights compose too: the goal
// keeps creeping while setLookAt damps toward it.
let idlePhase = 0;

function tickIdleOrbit(dt) {
  if (cine.active) return; // the showcase orbit owns the camera outright
  idlePhase += IDLE_POLAR_SPEED * dt;
  controls.rotate(
    IDLE_AZIMUTH_SPEED * dt,
    IDLE_POLAR_AMP * IDLE_POLAR_SPEED * Math.cos(idlePhase) * dt,
    true);
}

function ensureLabels(level) {
  if (!labelSystem) return;
  const anchors = computeLabelAnchors(level);
  // Broad levels get bigger type; the constant tapers as topics multiply.
  const baseHeight = 0.35 + 2.2 / Math.sqrt(anchors.length || 1);
  labelSystem.buildLevel(level, anchors, baseHeight, {
    broad: level === zoom.ladder[0], // region tier: letterspaced uppercase
  });
  labelSystem.setLevel(level);
}

// Re-sync every scope-dependent visual (point dim, label set, legend, level
// indicator) with the current drill path + level. Safe to call any time.
function applyScope() {
  const scope = currentScope();
  transitionColors(300);
  updateSizes();
  updateLevelIndicator();
  updateLegend();
  ensureLabels(currentLevel);
  if (labelSystem) {
    // Bottomed-out scope: the only label left would be the region's own
    // name, which the breadcrumb already shows — and it would sit right on
    // top of the conversations the user came here to pick. No labels.
    const bottomed = scope && scope.childLevel === scope.level;
    labelSystem.setScope(currentLevel,
      bottomed ? new Set()
        : scope && scope.childLevel === currentLevel ? scope.childTopics : null);
    labelSystem.setHighlight(selectedTopic);
  }
}

function onLevelChange(level) {
  currentLevel = level;
  selectedTopic = null; // topic ids are level-specific
  zoom.pinned = false;
  hoverTopic = null;
  updateInfo(null);
  if (labelSystem) labelSystem.setHover(null);
  applyScope();
}

// ---------------------------------------------------------------------------
// Click-drill navigation: labels are the primary way to move. Clicking one
// ENTERS that region: the camera frames its bounding sphere, everything
// outside dims hard, and only the region's genuine children (at the first
// finer level where it actually forks) get labels. The breadcrumb (and
// Esc / double-click) walks scope levels back out; root is global behavior.

function currentScope() {
  return crumbs.length ? crumbs[crumbs.length - 1] : null;
}

function setTier(t) {
  t = Math.max(0, Math.min(zoom.ladder.length - 1, t));
  zoom.tier = t;
  if (zoom.ladder[t] !== currentLevel) onLevelChange(zoom.ladder[t]);
}

// Layout provider seam: bounds of the ACTIVE layout for a doc set (null =
// every doc). Per-level re-layout will swap what posAttr holds; framing and
// anchors read the live buffer through here, never the raw positions.
function layoutBounds(docSet = null) {
  const pos = posAttr.array;
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < docOrder.length; i++) {
    if (docSet && !docSet.has(docOrder[i])) continue;
    cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2]; n++;
  }
  if (!n) return null;
  cx /= n; cy /= n; cz /= n;
  // Robust radius: a straggler doc shouldn't zoom the whole shot out, so
  // take the 92nd-percentile distance instead of the max.
  const d2s = [];
  for (let i = 0; i < docOrder.length; i++) {
    if (docSet && !docSet.has(docOrder[i])) continue;
    const dx = pos[i * 3] - cx, dy = pos[i * 3 + 1] - cy, dz = pos[i * 3 + 2] - cz;
    d2s.push(dx * dx + dy * dy + dz * dz);
  }
  d2s.sort((a, b) => a - b);
  const radius = Math.sqrt(d2s[Math.min(d2s.length - 1, Math.floor(d2s.length * 0.92))]);
  return { center: new THREE.Vector3(cx, cy, cz), radius };
}

// Distance that fits a bounding radius in the vertical FOV, with margin.
function fitDist(radius, cap = 26) {
  const fovFit = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
  return Math.min(cap, Math.max(3.5, fovFit * 1.3));
}

// Camera framing (bounding sphere, fit with margin) of a doc set.
function scopeFraming(docSet) {
  const b = layoutBounds(docSet);
  return b && { center: b.center, dist: fitDist(b.radius) };
}

// Build the scope for entering (level, topicId): member docs, plus the first
// finer level where the region genuinely forks into >=2 meaningful children
// (>= 5 docs or >= 5% of the region, and mostly inside it). Non-forking
// levels are skipped outright — that's what kills the X > X > X breadcrumb.
// If it never forks before/at leaf, the scope bottoms out: childLevel stays
// this level and the region's own label is the only one left.
function buildScope(level, topicId) {
  const assign = topicLevels.levels[level];
  const docSet = new Set();
  for (let i = 0; i < assign.length; i++) {
    if (assign[i] === topicId) docSet.add(i);
  }
  if (!docSet.size) return null;

  let childLevel = level;
  let childTopics = new Set([topicId]);
  const minDocs = Math.max(5, Math.ceil(docSet.size * 0.05));
  for (let j = zoom.ladder.indexOf(level) + 1; j < zoom.ladder.length; j++) {
    const lv = zoom.ladder[j];
    const a = topicLevels.levels[lv];
    const inside = {}, total = {};
    for (let i = 0; i < a.length; i++) {
      const t = a[i];
      if (t === -1) continue;
      total[t] = (total[t] || 0) + 1;
      if (docSet.has(i)) inside[t] = (inside[t] || 0) + 1;
    }
    const kids = Object.keys(inside).map(Number).filter(t =>
      inside[t] >= minDocs && inside[t] / total[t] >= 0.5);
    if (kids.length >= 2) {
      childLevel = lv;
      childTopics = new Set(kids);
      break;
    }
  }

  const framing = scopeFraming(docSet);
  if (!framing) return null;

  // Separation axis of the two biggest children (buffer space): the camera
  // approaches side-on to it, so the fork actually reads as two labels
  // instead of one child hiding behind the other.
  let sepAxis = null;
  if (childLevel !== level) {
    const a = topicLevels.levels[childLevel];
    const inScope = {};
    docSet.forEach(i => { inScope[a[i]] = (inScope[a[i]] || 0) + 1; });
    const top2 = [...childTopics]
      .sort((x, y) => (inScope[y] || 0) - (inScope[x] || 0)).slice(0, 2);
    const pos = posAttr.array;
    const acc = new Map(top2.map(t => [t, [0, 0, 0, 0]]));
    for (let i = 0; i < docOrder.length; i++) {
      const d = docOrder[i];
      if (!docSet.has(d) || !acc.has(a[d])) continue;
      const s = acc.get(a[d]);
      s[0] += pos[i * 3]; s[1] += pos[i * 3 + 1]; s[2] += pos[i * 3 + 2]; s[3]++;
    }
    const [s1, s2] = top2.map(t => acc.get(t));
    if (s1[3] && s2[3]) {
      sepAxis = new THREE.Vector3(
        s1[0] / s1[3] - s2[0] / s2[3],
        s1[1] / s1[3] - s2[1] / s2[3],
        s1[2] / s1[3] - s2[2] / s2[3]);
      sepAxis = sepAxis.lengthSq() > 1e-6 ? sepAxis.normalize() : null;
    }
  }

  return {
    level, topicId, label: getLabelForTopic(topicId),
    docSet, childLevel, childTopics, sepAxis,
    center: framing.center, dist: framing.dist,
  };
}

const MAX_SWING = 0.7;   // rad: no flight may relocate around the cloud
const POLAR_PAD = 0.55;  // rad: approaches stay out of top-down/bottom-up caps

function flyTo(center, dist, pendingTier = null, sepAxis = null) {
  stopCinematic();
  const dir = camera.position.clone().sub(center);
  if (dir.lengthSq() < 1e-6) dir.set(0, 0.25, 1);
  dir.normalize();
  const dir0 = dir.clone();
  // A fork should read as two children on screen: take the CLOSEST direction
  // perpendicular to their separation axis (kills the depth overlap) rather
  // than composing a whole new angle. The flight stays a small deliberate
  // arc — a little fancy, never a swoop over the cloud.
  if (sepAxis) {
    const perp = dir.clone().addScaledVector(sepAxis, -dir.dot(sepAxis));
    if (perp.lengthSq() > 1e-4) dir.copy(perp.normalize());
  }
  const swing = dir0.angleTo(dir);
  if (swing > MAX_SWING) dir.copy(dir0.lerp(dir, MAX_SWING / swing)).normalize();
  const pol = Math.acos(THREE.MathUtils.clamp(dir.y, -1, 1));
  const polC = THREE.MathUtils.clamp(pol, POLAR_PAD, Math.PI - POLAR_PAD);
  if (polC !== pol) {
    const xz = Math.hypot(dir.x, dir.z);
    if (xz > 1e-6) {
      const s = Math.sin(polC) / xz;
      dir.x *= s; dir.z *= s;
    } else {
      dir.x = Math.sin(polC); dir.z = 0;
    }
    dir.y = Math.cos(polC);
  }
  fly.active = true;
  fly.t0 = performance.now();
  fly.pendingTier = pendingTier;
  controls.smoothTime = FLY_SMOOTH;
  const to = center.clone().addScaledVector(dir, dist);
  const started = fly.t0;
  controls.setLookAt(to.x, to.y, to.z, center.x, center.y, center.z, true)
    .then(() => { if (fly.active && fly.t0 === started) cancelFly(); });
}

// Ends the flight state (the camera transition itself either finished or was
// taken over by the user's grab). A grab mid-flight keeps the descend honest:
// apply the pending tier now.
function cancelFly() {
  if (!fly.active) return;
  fly.active = false;
  controls.smoothTime = BASE_SMOOTH;
  if (fly.pendingTier !== null) { setTier(fly.pendingTier); fly.pendingTier = null; }
}

function tickFly() {
  if (!fly.active) return;
  const elapsed = performance.now() - fly.t0;
  // Descend mid-flight so the finer level fades in as the cluster fills the view.
  if (elapsed > 450 && fly.pendingTier !== null) {
    setTier(fly.pendingTier);
    fly.pendingTier = null;
  }
  // The transition's rest promise can drag on for seconds if a wheel nudges
  // the goal mid-flight (damped tail); settle the flight state on a deadline
  // so smoothTime and semantic zoom don't stay parked.
  if (elapsed > 1500) cancelFly();
}

function drillInto(topicId) {
  // Clicking the region you're already inside: just re-fit the camera —
  // never push a duplicate crumb.
  const top = currentScope();
  if (top && top.level === currentLevel && top.topicId === topicId) {
    flyTo(top.center, top.dist, null, top.sepAxis);
    return;
  }

  const scope = buildScope(currentLevel, topicId);
  if (!scope) return;
  crumbs.push(scope);
  // Drilling clears legend isolation (topic ids are level/scope specific).
  selectedTopic = null;
  hoverTopic = null;
  labelSystem.setHover(null);
  const tier = zoom.ladder.indexOf(scope.childLevel);
  if (scope.childLevel !== currentLevel) {
    // Level changes mid-flight (via pendingTier -> onLevelChange), which
    // re-applies scope visuals as the finer labels fade in.
    flyTo(scope.center, scope.dist, tier, scope.sepAxis);
    transitionColors(300); // dim the outside immediately, don't wait for it
    updateSizes();
  } else {
    // Bottomed out at this level (usually leaf): isolation-like state —
    // frame the topic; its points stay hoverable/clickable for detail.
    zoom.tier = tier;
    flyTo(scope.center, scope.dist, null);
    applyScope();
  }
  renderBreadcrumb();
}

// index -1 = root ("All"); otherwise pop back into that crumb's scope,
// restoring its framing and child label set.
function navigateToCrumb(index) {
  crumbs = crumbs.slice(0, index + 1);
  const scope = currentScope();
  if (!scope) {
    flyTo(zoom.home.center, zoom.tierDist[0], 0);
    if (zoom.ladder[0] === currentLevel) {
      applyScope(); // no tier change coming
    } else {
      transitionColors(300); // un-dim now; the level change lands mid-flight
      updateSizes();
    }
  } else {
    const tier = zoom.ladder.indexOf(scope.childLevel);
    if (scope.childLevel !== currentLevel) {
      flyTo(scope.center, scope.dist, tier, scope.sepAxis);
      transitionColors(300);
      updateSizes();
    } else {
      zoom.tier = tier;
      flyTo(scope.center, scope.dist, null);
      applyScope();
    }
  }
  renderBreadcrumb();
}

function upOneLevel() {
  if (selectedTopic !== null) { clearIsolation(); return; }
  if (crumbs.length > 0) { navigateToCrumb(crumbs.length - 2); return; }
  if (zoom.tier > 0) setShotTier(zoom.tier - 1); // root: step a rung coarser
}

function clearIsolation() {
  selectedTopic = null;
  zoom.pinned = false;
  labelSystem.setHighlight(null);
  transitionColors(300);
  updateSizes();
  updateLegend();
}

function onEscape() {
  const detail = document.getElementById('detail');
  if (detail && detail.style.display !== 'none') {
    detail.style.display = 'none';
    return;
  }
  upOneLevel();
}

function renderBreadcrumb() {
  const el = document.getElementById('breadcrumb');
  if (!el) return;
  let html = `<button class="crumb${crumbs.length === 0 ? ' current' : ''}" data-i="-1">All</button>`;
  crumbs.forEach((c, i) => {
    const last = i === crumbs.length - 1;
    html += `<span class="crumb-sep">&rsaquo;</span>` +
      `<button class="crumb${last ? ' current' : ''}" data-i="${i}" title="${c.label}">${c.label}</button>`;
  });
  el.innerHTML = html;
}

function setColorMode(mode) {
  colorMode = mode;
  for (const m of ['topic', 'time']) {
    document.getElementById(`mode-${m}`).classList.toggle('active', mode === m);
  }
  transitionColors();
  updateLegend();
}

function startPlayback() {
  playback.active = true;
  playback.start = performance.now();
  pointsMesh.count = 0;
}

function tickPlayback() {
  if (!playback.active) return;
  const t = Math.min(1, (performance.now() - playback.start) / playback.durationMs);
  const eased = t * t * (3 - 2 * t); // smoothstep
  const count = Math.max(1, Math.round(eased * positions.length));
  pointsMesh.count = count;
  const dateEl = document.getElementById('play-date');
  dateEl.textContent = fmtDate(docTimes[docOrder[count - 1]]);
  if (t >= 1) {
    playback.active = false;
    pointsMesh.count = positions.length;
    dateEl.textContent = '';
  }
}

function updateLevelIndicator() {
  document.getElementById('level-indicator').textContent = `${getTopicCount()} topics`;
}

// Doc counts per topic at the current level; scoped to the drilled region.
function getTopicCounts() {
  const scope = currentScope();
  const counts = {};
  topicLevels.levels[currentLevel].forEach((t, i) => {
    if (scope && !scope.docSet.has(i)) return;
    counts[t] = (counts[t] || 0) + 1;
  });
  return counts;
}

function fmtDate(epoch) {
  if (!epoch) return '?';
  return new Date(epoch * 1000).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

// The legend is demoted: in-scene labels are the primary way to read the
// map, so it collapses to its header by default. It stays as the
// topic-isolation affordance — expand it via the header.
function updateLegend() {
  const legend = document.getElementById('legend');
  const chevron = `<span class="legend-chevron">${legend.classList.contains('collapsed') ? '&#9656;' : '&#9662;'}</span>`;

  if (colorMode === 'time') {
    const stops = TIME_STOPS.map(c => '#' + c.getHexString()).join(', ');
    const undated = docTimes.filter(t => !(t > 0)).length;
    legend.innerHTML = `
      <div class="legend-title"><span>${chevron}Recency</span></div>
      <div id="legend-body">
        <div class="time-gradient" style="background:linear-gradient(to right, ${stops})"></div>
        <div class="time-range"><span>${fmtDate(timeMin)}</span><span>${fmtDate(timeMax)}</span></div>
        ${undated ? `<div class="time-range" style="margin-top:6px"><span style="color:#888">■ undated</span><span>${undated.toLocaleString()}</span></div>` : ''}
      </div>
    `;
    return;
  }

  const counts = getTopicCounts();
  const labels = topicLabels[currentLevel] || {};
  const spatial = getSpatialColors();
  const scope = currentScope();

  // Sort topics by count (descending), noise last. While drilled, only the
  // region's children are listed (isolation composes with the scope).
  const topics = Object.keys(counts)
    .map(Number)
    .filter(t => t !== -1)
    .filter(t => !scope || scope.childLevel !== currentLevel || scope.childTopics.has(t))
    .sort((a, b) => counts[b] - counts[a]);

  const clear = selectedTopic !== null
    ? '<button id="legend-clear" title="Clear selection">&times;</button>' : '';
  let html = `<div class="legend-title"><span>${chevron}Topics · ${topics.length}</span>${clear}</div>`;
  html += '<div id="legend-body">';

  topics.forEach(topicId => {
    const colorHex = '#' + (spatial[topicId]?.getHexString() ?? '333333');
    const label = labels[topicId] || `Topic ${topicId}`;
    const count = counts[topicId];
    
    html += `
      <div class="legend-item${topicId === selectedTopic ? ' selected' : ''}" data-topic="${topicId}">
        <span class="legend-color" style="background:${colorHex}"></span>
        <span class="legend-label">${label}</span>
        <span class="legend-count">${count}</span>
      </div>
    `;
  });
  
  // Add noise/unclustered at end
  if (counts[-1]) {
    html += `
      <div class="legend-item" data-topic="-1">
        <span class="legend-color" style="background:#333"></span>
        <span class="legend-label">Unclustered</span>
        <span class="legend-count">${counts[-1]}</span>
      </div>
    `;
  }

  html += '</div>';
  legend.innerHTML = html;
}

function createUI() {
  // Legend panel — collapsed by default; the in-scene labels carry the map.
  const legend = document.createElement('div');
  legend.id = 'legend';
  legend.className = 'panel collapsed';
  document.body.appendChild(legend);

  // Header click expands/collapses; row click isolates a topic
  // (click again or × to clear).
  legend.addEventListener('click', (e) => {
    if (e.target.id === 'legend-clear') {
      selectedTopic = null;
    } else if (e.target.closest('.legend-title')) {
      legend.classList.toggle('collapsed');
      updateLegend();
      return;
    } else {
      const row = e.target.closest('.legend-item');
      if (!row || colorMode === 'time') return;
      const topicId = Number(row.dataset.topic);
      selectedTopic = selectedTopic === topicId ? null : topicId;
    }
    // Isolation pins the hierarchy level: semantic zoom stops switching
    // levels (which would clear the selection) until the user clears it.
    zoom.pinned = selectedTopic !== null;
    labelSystem.setHighlight(selectedTopic);
    transitionColors(300);
    updateSizes();
    updateLegend();
  });

  // Control bar. No granularity slider: semantic zoom picks the level from
  // camera distance; a small indicator reports where you are.
  const controlBar = document.createElement('div');
  controlBar.id = 'control-bar';
  controlBar.className = 'panel';
  controlBar.innerHTML = `
    <div id="bar-row">
      <span id="breadcrumb" title="Scroll to step levels · click a label (or scroll on it) to drill in · Esc, double-click or scroll up to go back out"></span>
      <span class="bar-div"></span>
      <span class="mode-group">
        <button id="mode-topic" class="mode-btn active">Topic</button><button id="mode-time" class="mode-btn">Time</button>
      </span>
      <span id="level-indicator" title="Drill into labels for finer topics; breadcrumb climbs back out"></span>
      <button id="play-btn" class="mode-btn" title="Replay conversations in chronological order">&#9654; Replay</button>
      <button id="orbit-btn" class="mode-btn" title="Cinematic orbit (R)">&#10227; Orbit</button>
      <span id="play-date"></span>
    </div>
  `;
  document.body.appendChild(controlBar);

  // Breadcrumb clicks fly back to that tier's framing.
  document.getElementById('breadcrumb').addEventListener('click', (e) => {
    const btn = e.target.closest('.crumb');
    if (!btn || btn.classList.contains('current')) return;
    navigateToCrumb(Number(btn.dataset.i));
  });

  document.getElementById('mode-topic').addEventListener('click', () => setColorMode('topic'));
  document.getElementById('mode-time').addEventListener('click', () => setColorMode('time'));
  document.getElementById('play-btn').addEventListener('click', startPlayback);
  document.getElementById('orbit-btn').addEventListener('click', () =>
    cine.active ? stopCinematic() : startCinematic());

  // Info panel: stable header + a fixed hover slot so nothing jumps around.
  const info = document.createElement('div');
  info.id = 'info';
  info.className = 'panel';
  const dated = docTimes.filter(t => t > 0);
  const range = dated.length
    ? `${fmtDate(Math.min(...dated))} – ${fmtDate(Math.max(...dated))}` : '';
  info.innerHTML = `
    <h2>Semantic Atlas</h2>
    <p class="sub">${positions.length.toLocaleString()} AI conversations${range ? ' · ' + range : ''}</p>
    <div id="hover-slot"><p class="hint">Hover a point to preview · click for detail</p></div>
  `;
  document.body.appendChild(info);

  // Detail panel
  const detail = document.createElement('div');
  detail.id = 'detail';
  detail.className = 'panel';
  detail.style.display = 'none';
  document.body.appendChild(detail);

  // Add styles
  const style = document.createElement('style');
  style.textContent = `
    :root {
      --panel-bg: rgba(13, 15, 22, 0.82);
      --panel-border: 1px solid rgba(255,255,255,0.08);
      --text-dim: rgba(255,255,255,0.55);
      --text-faint: rgba(255,255,255,0.35);
    }
    .panel {
      position: fixed;
      background: var(--panel-bg);
      border: var(--panel-border);
      backdrop-filter: blur(14px);
      border-radius: 12px;
      color: #fff;
      font-family: system-ui, sans-serif;
      z-index: 100;
    }
    #legend {
      top: 20px;
      right: 20px;
      padding: 14px 16px;
      max-height: 72vh;
      overflow-y: auto;
      min-width: 200px;
      max-width: 260px;
    }
    .legend-title {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-dim);
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: var(--panel-border);
      cursor: pointer;
      user-select: none;
    }
    .legend-title:hover { color: #fff; }
    .legend-chevron {
      display: inline-block;
      width: 14px;
      color: var(--text-faint);
    }
    #legend.collapsed {
      min-width: 0;
      max-width: none;
      padding: 10px 14px;
    }
    #legend.collapsed .legend-title {
      margin-bottom: 0;
      padding-bottom: 0;
      border-bottom: none;
    }
    #legend.collapsed #legend-body { display: none; }
    #legend.collapsed #legend-clear { margin-left: 10px; }
    #legend-clear {
      background: none;
      border: none;
      color: var(--text-dim);
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
      padding: 0 2px;
    }
    #legend-clear:hover { color: #fff; }
    .legend-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 0;
      font-size: 12px;
      cursor: pointer;
    }
    .legend-item.selected {
      background: rgba(255,255,255,0.15);
      margin: 0 -8px;
      padding: 4px 8px;
      border-radius: 4px;
    }
    .legend-item:hover {
      background: rgba(255,255,255,0.05);
      margin: 0 -8px;
      padding: 4px 8px;
      border-radius: 4px;
    }
    .legend-color {
      width: 12px;
      height: 12px;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .legend-label {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      opacity: 0.9;
    }
    .legend-count {
      opacity: 0.5;
      font-size: 11px;
    }
    #control-bar {
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      padding: 12px 18px;
    }
    #bar-row {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    #level-indicator {
      min-width: 72px;
      text-align: center;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-dim);
      font-variant-numeric: tabular-nums;
      cursor: default;
    }
    .mode-btn {
      background: rgba(255,255,255,0.06);
      border: var(--panel-border);
      color: rgba(255,255,255,0.85);
      font-size: 12px;
      padding: 5px 12px;
      cursor: pointer;
      border-radius: 7px;
      white-space: nowrap;
    }
    .mode-btn:hover { background: rgba(255,255,255,0.16); }
    .mode-btn.active { background: rgba(123,170,247,0.28); border-color: rgba(123,170,247,0.5); }
    .mode-group { display: inline-flex; }
    .mode-group .mode-btn:first-child { border-radius: 7px 0 0 7px; border-right: none; }
    .mode-group .mode-btn:last-child { border-radius: 0 7px 7px 0; }
    #play-date {
      font-size: 12px;
      min-width: 66px;
      color: var(--text-dim);
      font-variant-numeric: tabular-nums;
    }
    #breadcrumb {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 38vw;
      overflow: hidden;
      white-space: nowrap;
    }
    .crumb {
      background: none;
      border: none;
      color: var(--text-dim);
      font-size: 12px;
      font-weight: 600;
      padding: 4px 4px;
      cursor: pointer;
      border-radius: 5px;
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .crumb[data-i="-1"] { max-width: none; flex-shrink: 0; }
    .crumb:hover { color: #fff; background: rgba(255,255,255,0.08); }
    .crumb.current { color: #fff; cursor: default; }
    .crumb.current:hover { background: none; }
    .crumb-sep { color: var(--text-faint); font-size: 13px; }
    .bar-div {
      width: 1px;
      height: 18px;
      background: rgba(255,255,255,0.12);
    }
    .time-gradient {
      height: 10px;
      border-radius: 5px;
      margin: 6px 0 4px;
    }
    .time-range {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      opacity: 0.6;
    }
    #info {
      top: 20px;
      left: 20px;
      padding: 14px 18px;
      width: 320px;
    }
    #info h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      letter-spacing: 0.01em;
    }
    #info .sub {
      margin: 3px 0 0;
      font-size: 12px;
      color: var(--text-dim);
    }
    #hover-slot {
      margin-top: 10px;
      padding-top: 10px;
      border-top: var(--panel-border);
      min-height: 34px;
    }
    #hover-slot p { margin: 0; }
    #hover-slot .hint { font-size: 12px; color: var(--text-faint); }
    #hover-slot .hover-title {
      font-size: 13px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    #hover-slot .hover-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 4px;
      font-size: 11px;
      color: var(--text-dim);
    }
    #detail {
      top: 176px;
      left: 20px;
      padding: 16px 18px;
      width: 320px;
      max-height: calc(100vh - 240px);
      overflow-y: auto;
    }
    #detail h3 {
      margin: 0 0 10px 0;
      font-size: 15px;
    }
    #detail .meta {
      font-size: 12px;
      opacity: 0.6;
      margin-bottom: 12px;
    }
    #detail .card-text {
      font-size: 13px;
      line-height: 1.5;
      white-space: pre-wrap;
    }
    #detail .close {
      position: absolute;
      top: 10px;
      right: 10px;
      background: none;
      border: none;
      color: white;
      font-size: 20px;
      cursor: pointer;
      opacity: 0.6;
    }
    #detail .close:hover {
      opacity: 1;
    }
  `;
  document.head.appendChild(style);

  updateLevelIndicator();
  updateLegend();
  renderBreadcrumb();
}

function updateInfo(index) {
  const slot = document.getElementById('hover-slot');

  if (index === null || index === -1) {
    slot.innerHTML = '<p class="hint">Hover a point to preview · click for detail</p>';
    return;
  }

  const id = topicLevels.ids[index];
  const card = cards[id];
  const topic = getTopicForDoc(index);
  const swatch = getSpatialColors()[topic];
  const dot = swatch ? `<span class="legend-color" style="background:#${swatch.getHexString()}"></span>` : '';

  slot.innerHTML = `
    <p class="hover-title">${card?.title || 'Untitled'}</p>
    <p class="hover-meta">${dot}${getLabelForTopic(topic)} · ${card?.source || '?'}${docTimes[index] > 0 ? ' · ' + fmtDate(docTimes[index]) : ''}</p>
  `;
}

function showDetail(index) {
  const id = topicLevels.ids[index];
  const card = cards[id];
  const topic = getTopicForDoc(index);
  const topicLabel = getLabelForTopic(topic);

  const detail = document.getElementById('detail');
  detail.innerHTML = `
    <button class="close" onclick="document.getElementById('detail').style.display='none'">&times;</button>
    <h3>${card?.title || 'Untitled'}</h3>
    <div class="meta">
      ${card?.source || 'Unknown'} • Topic: ${topicLabel}
    </div>
    <div class="card-text">${card?.card_text || 'No preview available'}</div>
  `;
  detail.style.display = 'block';
}

function setHoverTopic(topicId) {
  if (hoverTopic === topicId) return;
  hoverTopic = topicId;
  labelSystem.setHover(topicId);
  transitionColors(160);
  if (topicId === null) updateInfo(hoveredIndex === -1 ? null : hoveredIndex);
}

// Hover slot content while the cursor is on a topic label.
function updateTopicHover(topicId) {
  const slot = document.getElementById('hover-slot');
  const counts = getTopicCounts();
  const swatch = getSpatialColors()[topicId];
  const dot = swatch ? `<span class="legend-color" style="background:#${swatch.getHexString()}"></span>` : '';
  slot.innerHTML = `
    <p class="hover-title">${getLabelForTopic(topicId)}</p>
    <p class="hover-meta">${dot}${(counts[topicId] || 0).toLocaleString()} conversations · click to zoom in</p>
  `;
}

// Screen-space point picking: instanced sprites can't use Raycaster's Points
// path, and 5.3k projections per mousemove is cheap. Returns the buffer index
// of the nearest drawn point within a small px radius, or -1.
const _pickMat = new THREE.Matrix4();
function pickPoint(px, py, radius = 9) {
  if (!pointsMesh) return -1;
  _pickMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const me = _pickMat.elements;
  const pos = posAttr.array;
  const w = window.innerWidth, h = window.innerHeight;
  const n = Math.min(pointsMesh.count, positions.length);
  const scope = currentScope();
  let best = -1, bestD2 = radius * radius;
  for (let i = 0; i < n; i++) {
    // Dimmed points aren't hoverable: outside the drilled region, or outside
    // an isolated topic.
    if (scope && !scope.docSet.has(docOrder[i])) continue;
    if (selectedTopic !== null &&
        getTopicForDoc(docOrder[i]) !== selectedTopic) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const cw = me[3] * x + me[7] * y + me[11] * z + me[15];
    if (cw <= 0) continue; // behind the camera
    const sx = ((me[0] * x + me[4] * y + me[8] * z + me[12]) / cw * 0.5 + 0.5) * w;
    const sy = (-(me[1] * x + me[5] * y + me[9] * z + me[13]) / cw * 0.5 + 0.5) * h;
    const dx = sx - px, dy = sy - py;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  return best;
}

// Individual conversations are only selectable once the view is ABOUT
// conversations: a bottomed-out drill scope or a legend-isolated topic.
// Everywhere else the level's regions are the subjects, so points stand for
// their region — hover highlights it, click enters it.
function conversationsSelectable() {
  if (selectedTopic !== null) return true;
  const scope = currentScope();
  return !!scope && scope.childLevel === scope.level;
}

// The camera never stops, so hover can't be an event-time snapshot: labels
// glide and points drift under a stationary cursor. onMouseMove just records
// the cursor; resolveHover re-derives what's under it EVERY FRAME, so the
// hover card and click targets are always true at the moment of the click.
let mouse = { x: 0, y: 0, seen: false };

function onMouseMove(e) {
  mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true;
  resolveHover();
}

function resolveHover() {
  if (!mouse.seen || !labelSystem) return;

  // Region mode gets a fat grab radius: the subject is the cluster's area,
  // not an individual point, so gaps between points shouldn't drop the hover.
  const conv = conversationsSelectable();
  const hit = pickPoint(mouse.x, mouse.y, conv ? 9 : 28);

  // Conversation mode: points beat label rects — a label may not steal the
  // conversations under it. Everywhere else labels win: they're navigation.
  if (conv && hit !== -1) {
    const index = docOrder[hit];
    const changed = hoveredIndex !== index;
    hoveredIndex = index;
    setHoverTopic(null);
    if (changed) updateInfo(index);
    renderer.domElement.style.cursor = 'pointer';
    return;
  }

  const lab = labelSystem.labelAt(mouse.x, mouse.y);
  if (lab) {
    if (hoverTopic !== lab.topicId) updateTopicHover(lab.topicId);
    setHoverTopic(lab.topicId);
    hoveredIndex = -1;
    renderer.domElement.style.cursor = 'pointer';
    return;
  }

  if (hit !== -1 && !conv) {
    // Region mode: hovering any point in a cluster hovers the region itself
    // (only regions the scope actually labels — not unclustered noise).
    hoveredIndex = -1;
    const t = getTopicForDoc(docOrder[hit]);
    const scope = currentScope();
    if (t !== -1 && (!scope || scope.childTopics.has(t))) {
      if (hoverTopic !== t) updateTopicHover(t);
      setHoverTopic(t);
      renderer.domElement.style.cursor = 'pointer';
      return;
    }
  }
  setHoverTopic(null);
  if (hoveredIndex !== -1) {
    hoveredIndex = -1;
    updateInfo(null);
  }
  renderer.domElement.style.cursor = 'default';
}

function wasDrag(e) {
  return Math.hypot(e.clientX - dragOrigin.x, e.clientY - dragOrigin.y) > 5;
}

function onClick(e) {
  if (wasDrag(e)) return;
  const lab = labelSystem ? labelSystem.labelAt(e.clientX, e.clientY) : null;
  if (lab) {
    drillInto(lab.topicId);
    return;
  }
  if (hoveredIndex !== -1) {
    showDetail(hoveredIndex);
    return;
  }
  // Region mode: a click anywhere in a hovered region enters it.
  if (hoverTopic !== null) drillInto(hoverTopic);
}

// Double-click on empty space climbs one tier.
function onDblClick(e) {
  if (wasDrag(e)) return;
  if (labelSystem && labelSystem.labelAt(e.clientX, e.clientY)) return;
  if (hoveredIndex !== -1 || hoverTopic !== null) return;
  upOneLevel();
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function startCinematic() {
  // Enter the ellipse from wherever the camera is now: match the current
  // azimuth and radius so there's no visible jump.
  const r = Math.hypot(camera.position.x, camera.position.z);
  cine.theta = Math.atan2(camera.position.z / 0.78, camera.position.x / 1.12);
  cine.a = r * 1.12;
  cine.b = r * 0.78;
  cine.y0 = camera.position.y;
  cine.bob = Math.max(2, r * 0.12);
  cine.last = performance.now();
  cine.active = true;
  controls.enabled = false;
}

function stopCinematic() {
  if (!cine.active) return;
  cine.active = false;
  controls.enabled = true;
  // Resync controls to the camera's new position.
  const p = camera.position;
  controls.setLookAt(p.x, p.y, p.z, 0, 0, 0, false);
}

function tickCinematic() {
  if (!cine.active) return;
  const now = performance.now();
  const dt = Math.min(0.1, (now - cine.last) / 1000);
  cine.last = now;
  cine.theta += cine.speed * dt; // 0.12 rad/s ≈ 1 lap / 52s
  camera.position.set(
    cine.a * Math.cos(cine.theta),
    cine.y0 + cine.bob * Math.sin(cine.theta * 0.5),
    cine.b * Math.sin(cine.theta)
  );
  camera.lookAt(0, 0, 0);
}

let lastFrame = 0;

// Labels must not sit under the UI: refresh panel rects a few times a second.
let panelRects = [];
let panelRectsAt = 0;
function getPanelRects(now) {
  if (now - panelRectsAt > 250) {
    panelRectsAt = now;
    panelRects = [];
    for (const id of ['info', 'control-bar', 'legend', 'detail']) {
      const el = document.getElementById(id);
      if (!el || el.style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0) panelRects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
    }
  }
  return panelRects;
}

// Camera proximity gives points presence: nearer than ~14 units they grow
// (up to ~2.4x) and turn fully opaque, so cluster interiors aren't dust.
function tickPointPresence() {
  if (!pointsMesh) return;
  uPxScale.value = window.innerHeight /
    (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5));
  const d = controls.distance;
  const t = 1 - Math.min(1, Math.max(0, (d - 5) / 15)); // 1 near, 0 far
  const e = t * t * (3 - 2 * t);
  uPointBoost.value = 1 + 1.9 * e;
  uPointOpacity.value = 0.85 + 0.15 * e;
}

function animate() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastFrame) / 1000) || 0.016;
  lastFrame = now;
  tickPlayback();
  tickCinematic();
  tickFly();
  tickIdleOrbit(dt);
  // camera-controls drives its own setLookAt flights; only the manual
  // cinematic orbit moves the camera behind its back.
  if (!cine.active) controls.update(dt);
  tickColorAnim();
  tickPointPresence();
  if (labelSystem) {
    labelSystem.update(camera,
      { w: window.innerWidth, h: window.innerHeight }, dt, getPanelRects(now));
  }
  resolveHover(); // after labels move: hover must be true against THIS frame
  renderer.render(scene, camera);
}

async function main() {
  await loadData();
  await init();
  await ensureLabelFont(); // font must be resident before the SDF atlas rasterizes
  createUI();
  createPoints();
  labelSystem = createLabelSystem(scene);
  setupSemanticZoom();
  renderer.setAnimationLoop(animate);

  // Debug handle for automated verification (harmless in production).
  window.__atlas = {
    get camera() { return camera; },
    get controls() { return controls; },
    get level() { return currentLevel; },
    get zoom() { return zoom; },
    get labels() { return labelSystem; },
    get crumbs() { return crumbs; },
    get scope() { return currentScope(); },
    get colAttr() { return colAttr; },
    get docOrder() { return docOrder; },
    get fly() { return fly; },
    get hoverTopic() { return hoverTopic; },
    get tier() { return zoom.tier; },
    get hoveredIndex() { return hoveredIndex; },
    topicAt(x, y) { const h = pickPoint(x, y); return h === -1 ? null : getTopicForDoc(docOrder[h]); },
    labelTopicAt(x, y) { return labelSystem.labelAt(x, y)?.topicId ?? null; },
    drill(topicId) { drillInto(topicId); },
    up() { upOneLevel(); },
    stepDeeper() { stepDeeper(); },
    stepOut() { stepOut(); },
    setDist(d) { controls.dollyTo(d, false); },
  };
}

main();
