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

  positions.forEach((p, i) => {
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
    const topic = getTopicForDoc(i);
    color.set(getColorForTopic(topic));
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
  updateColors();
  updateInfo(null);
  updateSliderLabel();
  updateLegend();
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

function updateLegend() {
  const legend = document.getElementById('legend');
  const counts = getTopicCounts();
  const labels = topicLabels[currentLevel] || {};
  
  // Sort topics by count (descending), noise last
  const topics = Object.keys(counts)
    .map(Number)
    .filter(t => t !== -1)
    .sort((a, b) => counts[b] - counts[a]);
  
  let html = '<div class="legend-title">Topics</div>';
  
  topics.forEach(topicId => {
    const color = getColorForTopic(topicId);
    const colorHex = '#' + color.toString(16).padStart(6, '0');
    const label = labels[topicId] || `Topic ${topicId}`;
    const count = counts[topicId];
    
    html += `
      <div class="legend-item" data-topic="${topicId}">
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
  `;
  document.body.appendChild(sliderContainer);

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
      cursor: default;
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
      <p>5,155 AI conversations • ${topicCount} topics</p>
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
    const index = intersects[0].index;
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

function animate() {
  controls.update();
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
