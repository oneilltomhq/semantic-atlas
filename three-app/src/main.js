import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

let scene, camera, renderer, controls;
let pointsMesh = null;
let raycaster = new THREE.Raycaster();
let mouse = new THREE.Vector2();
let hoveredIndex = -1;

// Data
let positions = [];      // {id, x, y, z}[]
let cards = {};          // id -> {title, card_text, source}
let topicLevels = null;  // {ids, levels, level_order}
let topicLabels = null;  // {level: {topicId: label}}
let currentLevel = 'leaf';
let colorMode = 'space'; // 'topic' | 'space' | 'time'
let selectedTopic = null; // topic id isolated via legend click, or null
let spatialColorCache = {}; // level -> {topicId: THREE.Color}, gamut-style hues
let docOrder = [];       // buffer index -> doc index, sorted by updated_at
let docTimes = [];       // doc index -> epoch seconds (0 if unknown)
let timeMin = 0, timeMax = 1;
let playback = { active: false, start: 0, durationMs: 20000 };
// Cinematic camera: elliptical orbit with a slow vertical bob ('r' to toggle).
let cine = { active: false, theta: 0, a: 30, b: 22, y0: 0, bob: 4, speed: 0.12, last: 0 };

// Color palette (extended for more topics)
const COLORS = [
  0x4285f4, 0xea4335, 0xfbbc04, 0x34a853, 0xff6d01,
  0x46bdc6, 0x7baaf7, 0xf07b72, 0xfcd04f, 0x5bb974,
  0xffa726, 0x78909c, 0xab47bc, 0x26a69a, 0xec407a,
  0x8d6e63, 0x5c6bc0, 0x29b6f6, 0x66bb6a, 0xffca28,
  0xff7043, 0x9575cd, 0x4db6ac, 0xf06292, 0xaed581,
  0x4dd0e1, 0xba68c8, 0x81c784, 0xffb74d, 0x64b5f6,
];
const NOISE_COLOR = 0x333333;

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

function leafTopicCount() {
  const topics = new Set(topicLevels.levels.leaf);
  topics.delete(-1);
  return topics.size;
}

function getTopicForDoc(docIndex) {
  return topicLevels.levels[currentLevel][docIndex];
}

function getColorForTopic(topicId) {
  if (topicId === -1) return NOISE_COLOR;
  return COLORS[topicId % COLORS.length];
}

// Gamut-style spatial colors: hue = azimuth of the topic centroid around the
// cloud center, lightness = centroid height. Semantically-near topics land on
// near hues, so color flows coherently across the space.
function getSpatialColors() {
  if (spatialColorCache[currentLevel]) return spatialColorCache[currentLevel];

  const assignments = topicLevels.levels[currentLevel];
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
  spatialColorCache[currentLevel] = colors;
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

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;

  window.addEventListener('resize', onResize);
  renderer.domElement.addEventListener('mousemove', onMouseMove);
  renderer.domElement.addEventListener('click', onClick);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
      cine.active ? stopCinematic() : startCinematic();
    }
  });
  // Grabbing the mouse hands the camera back to the user.
  renderer.domElement.addEventListener('pointerdown', stopCinematic);

  // Adjust raycaster for points
  raycaster.params.Points.threshold = 0.3;
}

function createPoints() {
  // Clear existing
  if (pointsMesh) {
    scene.remove(pointsMesh);
    pointsMesh.geometry.dispose();
    pointsMesh.material.dispose();
  }

  const count = positions.length;
  const geometry = new THREE.BufferGeometry();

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

  geometry.setAttribute('position', new THREE.BufferAttribute(posArray, 3));

  // Colors
  const colorArray = new Float32Array(count * 3);
  updateColors(colorArray);
  geometry.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));

  const material = new THREE.PointsMaterial({
    size: 0.15,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.85,
  });

  pointsMesh = new THREE.Points(geometry, material);
  scene.add(pointsMesh);
}

function updateColors(colorArray) {
  const count = positions.length;
  if (!colorArray) {
    colorArray = pointsMesh.geometry.attributes.color.array;
  }

  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const docIdx = docOrder[i];
    if (colorMode === 'time') {
      // Undated docs render grey rather than masquerading as the oldest.
      if (docTimes[docIdx] > 0) getColorForTime(docTimes[docIdx], color);
      else color.set(NOISE_COLOR);
    } else if (colorMode === 'space') {
      const spatial = getSpatialColors()[getTopicForDoc(docIdx)];
      if (spatial) color.copy(spatial);
      else color.set(NOISE_COLOR);
    } else {
      color.set(getColorForTopic(getTopicForDoc(docIdx)));
    }
    // Legend selection dims everything outside the chosen topic.
    if (selectedTopic !== null && getTopicForDoc(docIdx) !== selectedTopic) {
      color.multiplyScalar(0.12);
    }
    colorArray[i * 3] = color.r;
    colorArray[i * 3 + 1] = color.g;
    colorArray[i * 3 + 2] = color.b;
  }

  if (pointsMesh) {
    pointsMesh.geometry.attributes.color.needsUpdate = true;
  }
}

function onLevelChange(level) {
  currentLevel = level;
  selectedTopic = null; // topic ids are level-specific
  updateColors();
  updateInfo(null);
  updateSliderLabel();
  updateLegend();
}

function setColorMode(mode) {
  colorMode = mode;
  for (const m of ['topic', 'space', 'time']) {
    document.getElementById(`mode-${m}`).classList.toggle('active', mode === m);
  }
  updateColors();
  updateLegend();
}

function startPlayback() {
  playback.active = true;
  playback.start = performance.now();
  pointsMesh.geometry.setDrawRange(0, 0);
}

function tickPlayback() {
  if (!playback.active) return;
  const t = Math.min(1, (performance.now() - playback.start) / playback.durationMs);
  const eased = t * t * (3 - 2 * t); // smoothstep
  const count = Math.max(1, Math.round(eased * positions.length));
  pointsMesh.geometry.setDrawRange(0, count);
  const dateEl = document.getElementById('play-date');
  dateEl.textContent = fmtDate(docTimes[docOrder[count - 1]]);
  if (t >= 1) {
    playback.active = false;
    pointsMesh.geometry.setDrawRange(0, Infinity);
    dateEl.textContent = '';
  }
}

function updateSliderLabel() {
  const topicCount = getTopicCount();
  const levelLabel = currentLevel === 'leaf' ? 'Max Detail' : `${currentLevel} Topics`;
  document.getElementById('slider-label').textContent = `${levelLabel} (${topicCount} visible)`;
}

function getTopicCounts() {
  const counts = {};
  topicLevels.levels[currentLevel].forEach(t => {
    counts[t] = (counts[t] || 0) + 1;
  });
  return counts;
}

function fmtDate(epoch) {
  if (!epoch) return '?';
  return new Date(epoch * 1000).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

function updateLegend() {
  const legend = document.getElementById('legend');

  if (colorMode === 'time') {
    const stops = TIME_STOPS.map(c => '#' + c.getHexString()).join(', ');
    const undated = docTimes.filter(t => !(t > 0)).length;
    legend.innerHTML = `
      <div class="legend-title">Recency</div>
      <div class="time-gradient" style="background:linear-gradient(to right, ${stops})"></div>
      <div class="time-range"><span>${fmtDate(timeMin)}</span><span>${fmtDate(timeMax)}</span></div>
      ${undated ? `<div class="time-range" style="margin-top:6px"><span style="color:#888">■ undated</span><span>${undated.toLocaleString()}</span></div>` : ''}
    `;
    return;
  }

  const counts = getTopicCounts();
  const labels = topicLabels[currentLevel] || {};
  const spatial = colorMode === 'space' ? getSpatialColors() : null;

  // Sort topics by count (descending), noise last
  const topics = Object.keys(counts)
    .map(Number)
    .filter(t => t !== -1)
    .sort((a, b) => counts[b] - counts[a]);

  let html = '<div class="legend-title">Topics</div>';

  topics.forEach(topicId => {
    const colorHex = spatial
      ? '#' + (spatial[topicId]?.getHexString() ?? '333333')
      : '#' + getColorForTopic(topicId).toString(16).padStart(6, '0');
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
  
  legend.innerHTML = html;
}

function createUI() {
  // Legend panel
  const legend = document.createElement('div');
  legend.id = 'legend';
  document.body.appendChild(legend);

  // Click a legend row to isolate that topic (click again to clear).
  legend.addEventListener('click', (e) => {
    const row = e.target.closest('.legend-item');
    if (!row || colorMode === 'time') return;
    const topicId = Number(row.dataset.topic);
    selectedTopic = selectedTopic === topicId ? null : topicId;
    updateColors();
    updateLegend();
  });

  // Slider container
  const sliderContainer = document.createElement('div');
  sliderContainer.id = 'slider-container';
  // Slider index is reversed (right = more detail), so the initial value must be
  // mirrored too. broadLevel is the coarsest level; the detailed end is the leaf count.
  const broadLevel = topicLevels.level_order[topicLevels.level_order.length - 1];
  const initialIdx = topicLevels.level_order.length - 1
    - topicLevels.level_order.indexOf(currentLevel);
  sliderContainer.innerHTML = `
    <div id="slider-label">${currentLevel === 'leaf' ? 'Max Detail' : currentLevel + ' Topics'}</div>
    <input type="range" id="level-slider" min="0" max="${topicLevels.level_order.length - 1}" value="${initialIdx}" />
    <div id="slider-range">
      <span>Broad (${broadLevel})</span>
      <span>Detailed (${leafTopicCount()})</span>
    </div>
    <div id="mode-row">
      <span class="mode-group">
        <button id="mode-topic" class="mode-btn">Topic</button><button id="mode-space" class="mode-btn active">Space</button><button id="mode-time" class="mode-btn">Time</button>
      </span>
      <button id="play-btn" class="mode-btn">&#9654; Replay history</button>
      <span id="play-date"></span>
    </div>
  `;
  document.body.appendChild(sliderContainer);

  document.getElementById('mode-topic').addEventListener('click', () => setColorMode('topic'));
  document.getElementById('mode-space').addEventListener('click', () => setColorMode('space'));
  document.getElementById('mode-time').addEventListener('click', () => setColorMode('time'));
  document.getElementById('play-btn').addEventListener('click', startPlayback);

  const slider = document.getElementById('level-slider');
  slider.addEventListener('input', (e) => {
    const idx = parseInt(e.target.value);
    const level = topicLevels.level_order[topicLevels.level_order.length - 1 - idx]; // Reverse so right = more detail
    onLevelChange(level);
  });

  // Info panel
  const info = document.createElement('div');
  info.id = 'info';
  info.innerHTML = `<h2>Conversation Explorer</h2><p>${positions.length.toLocaleString()} AI conversations</p><p>Drag slider to change topic granularity</p>`;
  document.body.appendChild(info);

  // Detail panel
  const detail = document.createElement('div');
  detail.id = 'detail';
  detail.style.display = 'none';
  document.body.appendChild(detail);

  // Add styles
  const style = document.createElement('style');
  style.textContent = `
    #legend {
      position: fixed;
      top: 20px;
      right: 20px;
      background: rgba(0,0,0,0.85);
      padding: 12px 16px;
      border-radius: 8px;
      color: white;
      font-family: system-ui, sans-serif;
      max-height: 70vh;
      overflow-y: auto;
      z-index: 100;
      min-width: 180px;
      max-width: 250px;
    }
    .legend-title {
      font-weight: 600;
      font-size: 13px;
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid rgba(255,255,255,0.2);
    }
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
    #slider-container {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      background: rgba(0,0,0,0.8);
      padding: 15px 25px;
      border-radius: 12px;
      color: white;
      font-family: system-ui, sans-serif;
      z-index: 100;
      min-width: 300px;
    }
    #slider-label {
      text-align: center;
      margin-bottom: 10px;
      font-size: 14px;
      font-weight: 500;
    }
    #level-slider {
      width: 100%;
      cursor: pointer;
    }
    #slider-range {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      opacity: 0.6;
      margin-top: 5px;
    }
    #mode-row {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 12px;
      justify-content: center;
    }
    .mode-btn {
      background: rgba(255,255,255,0.1);
      border: 1px solid rgba(255,255,255,0.2);
      color: white;
      font-size: 12px;
      padding: 4px 12px;
      cursor: pointer;
    }
    .mode-btn:hover { background: rgba(255,255,255,0.2); }
    .mode-btn.active { background: rgba(255,255,255,0.3); }
    .mode-group .mode-btn:first-child { border-radius: 5px 0 0 5px; border-right: none; }
    .mode-group .mode-btn:last-child { border-radius: 0 5px 5px 0; }
    #play-btn { border-radius: 5px; }
    #play-date {
      font-size: 12px;
      min-width: 70px;
      opacity: 0.8;
      font-variant-numeric: tabular-nums;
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
      position: fixed;
      top: 20px;
      left: 20px;
      background: rgba(0,0,0,0.8);
      padding: 15px 20px;
      border-radius: 8px;
      color: white;
      font-family: system-ui, sans-serif;
      max-width: 350px;
      z-index: 100;
    }
    #info h2 {
      margin: 0 0 8px 0;
      font-size: 16px;
      font-weight: 600;
    }
    #info p {
      margin: 4px 0;
      font-size: 13px;
      opacity: 0.8;
    }
    #info .topic-label {
      display: inline-block;
      background: rgba(255,255,255,0.15);
      padding: 2px 8px;
      border-radius: 4px;
      margin-top: 4px;
    }
    #detail {
      position: fixed;
      top: 20px;
      right: 20px;
      background: rgba(0,0,0,0.9);
      padding: 20px;
      border-radius: 8px;
      color: white;
      font-family: system-ui, sans-serif;
      max-width: 400px;
      max-height: 60vh;
      overflow-y: auto;
      z-index: 100;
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

  updateSliderLabel();
  updateLegend();
}

function updateInfo(index) {
  const info = document.getElementById('info');
  
  if (index === null || index === -1) {
    const topicCount = getTopicCount();
    info.innerHTML = `
      <h2>Conversation Explorer</h2>
      <p>${positions.length.toLocaleString()} AI conversations • ${topicCount} topics</p>
      <p>Hover over points to explore</p>
    `;
    return;
  }

  const id = topicLevels.ids[index];
  const card = cards[id];
  const topic = getTopicForDoc(index);
  const topicLabel = getLabelForTopic(topic);

  info.innerHTML = `
    <h2>${card?.title || 'Untitled'}</h2>
    <p>${card?.source || 'Unknown source'}</p>
    <p><span class="topic-label">${topicLabel}</span></p>
    <p style="margin-top:8px;opacity:0.5;font-size:11px">Click for details</p>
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

function onMouseMove(e) {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObject(pointsMesh);

  if (intersects.length > 0) {
    const index = docOrder[intersects[0].index]; // buffer idx -> doc idx
    if (hoveredIndex !== index) {
      hoveredIndex = index;
      updateInfo(index);
      renderer.domElement.style.cursor = 'pointer';
    }
  } else {
    if (hoveredIndex !== -1) {
      hoveredIndex = -1;
      updateInfo(null);
      renderer.domElement.style.cursor = 'default';
    }
  }
}

function onClick() {
  if (hoveredIndex !== -1) {
    showDetail(hoveredIndex);
  }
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
  // Resync OrbitControls to the camera's new position.
  controls.target.set(0, 0, 0);
  controls.update();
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

function animate() {
  tickPlayback();
  tickCinematic();
  if (!cine.active) controls.update();
  renderer.render(scene, camera);
}

async function main() {
  await loadData();
  await init();
  createUI();
  createPoints();
  renderer.setAnimationLoop(animate);
}

main();
