import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

let scene, camera, renderer, controls;
let pointsMesh = null;
let raycaster = new THREE.Raycaster();
let mouse = new THREE.Vector2();
let hoveredIndex = -1;

// Data
let projects = [];       // Full project data
let currentFilter = 'all'; // Topic filter
let filteredIndices = []; // Indices into projects array for current filter

// Color palette - warmer for projects
const COLORS = [
  0xff6b6b, 0x4ecdc4, 0xffe66d, 0x95e1d3, 0xf38181,
  0xaa96da, 0xfcbad3, 0xa8d8ea, 0xf9ed69, 0x6c5ce7,
  0x74b9ff, 0x00b894, 0xe17055, 0xfdcb6e, 0xe84393,
  0x0984e3, 0x00cec9, 0xd63031, 0x6c5ce7, 0xffeaa7,
];

async function loadData() {
  const res = await fetch('/projects.jsonl');
  const text = await res.text();
  projects = text.trim().split('\n').map(line => JSON.parse(line));
  
  // Build initial filter (all)
  filteredIndices = projects.map((_, i) => i);
}

function getTopics() {
  const topics = {};
  projects.forEach(p => {
    topics[p.topic_label] = (topics[p.topic_label] || 0) + 1;
  });
  return Object.entries(topics).sort((a, b) => b[1] - a[1]);
}

function getColorForTopic(topicLabel) {
  const topics = [...new Set(projects.map(p => p.topic_label))];
  const idx = topics.indexOf(topicLabel);
  return COLORS[idx % COLORS.length];
}

async function init() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0a12);

  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
  camera.position.set(0, 0, 25);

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

  raycaster.params.Points.threshold = 0.4;
}

function createPoints() {
  if (pointsMesh) {
    scene.remove(pointsMesh);
    pointsMesh.geometry.dispose();
    pointsMesh.material.dispose();
  }

  const count = filteredIndices.length;
  if (count === 0) return;
  
  const geometry = new THREE.BufferGeometry();

  // Find bounds
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  
  filteredIndices.forEach(i => {
    const p = projects[i];
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  });

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const centerZ = (minZ + maxZ) / 2;
  const range = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const scale = 18 / range;

  // Positions
  const posArray = new Float32Array(count * 3);
  filteredIndices.forEach((pi, i) => {
    const p = projects[pi];
    posArray[i * 3] = (p.x - centerX) * scale;
    posArray[i * 3 + 1] = (p.y - centerY) * scale;
    posArray[i * 3 + 2] = (p.z - centerZ) * scale;
  });
  geometry.setAttribute('position', new THREE.BufferAttribute(posArray, 3));

  // Colors - vary by score brightness
  const colorArray = new Float32Array(count * 3);
  const color = new THREE.Color();
  filteredIndices.forEach((pi, i) => {
    const p = projects[pi];
    color.set(getColorForTopic(p.topic_label));
    // Brighter for higher scores
    const brightness = 0.6 + (p.project_score / 12) * 0.4;
    colorArray[i * 3] = color.r * brightness;
    colorArray[i * 3 + 1] = color.g * brightness;
    colorArray[i * 3 + 2] = color.b * brightness;
  });
  geometry.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));

  // Size attribute - larger for higher scores
  const sizeArray = new Float32Array(count);
  filteredIndices.forEach((pi, i) => {
    const p = projects[pi];
    sizeArray[i] = 0.15 + (p.project_score / 12) * 0.2;
  });
  geometry.setAttribute('size', new THREE.BufferAttribute(sizeArray, 1));

  const material = new THREE.PointsMaterial({
    size: 0.25,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.9,
  });

  pointsMesh = new THREE.Points(geometry, material);
  scene.add(pointsMesh);
}

function applyFilter(topicLabel) {
  currentFilter = topicLabel;
  if (topicLabel === 'all') {
    filteredIndices = projects.map((_, i) => i);
  } else {
    filteredIndices = projects
      .map((p, i) => p.topic_label === topicLabel ? i : -1)
      .filter(i => i !== -1);
  }
  createPoints();
  updateLegend();
  updateInfo(null);
}

function createUI() {
  // Legend panel (with clickable filters)
  const legend = document.createElement('div');
  legend.id = 'legend';
  document.body.appendChild(legend);

  // Info panel
  const info = document.createElement('div');
  info.id = 'info';
  document.body.appendChild(info);

  // Detail panel
  const detail = document.createElement('div');
  detail.id = 'detail';
  detail.style.display = 'none';
  document.body.appendChild(detail);

  // Score legend
  const scoreLegend = document.createElement('div');
  scoreLegend.id = 'score-legend';
  document.body.appendChild(scoreLegend);

  const style = document.createElement('style');
  style.textContent = `
    #legend {
      position: fixed;
      bottom: 20px;
      left: 20px;
      background: rgba(0,0,0,0.85);
      padding: 12px 16px;
      border-radius: 8px;
      color: white;
      max-height: 50vh;
      overflow-y: auto;
      z-index: 100;
      min-width: 200px;
      max-width: 280px;
    }
    .legend-title {
      font-weight: 600;
      font-size: 13px;
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid rgba(255,255,255,0.2);
      display: flex;
      justify-content: space-between;
    }
    .legend-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 4px;
      font-size: 12px;
      cursor: pointer;
      border-radius: 4px;
      transition: background 0.15s;
    }
    .legend-item:hover, .legend-item.active {
      background: rgba(255,255,255,0.1);
    }
    .legend-item.active {
      background: rgba(255,255,255,0.2);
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
    }
    .legend-count {
      opacity: 0.5;
      font-size: 11px;
    }
    #info {
      position: fixed;
      top: 20px;
      left: 20px;
      background: rgba(0,0,0,0.85);
      padding: 15px 20px;
      border-radius: 8px;
      color: white;
      max-width: 380px;
      z-index: 100;
    }
    #info h2 {
      margin: 0 0 8px 0;
      font-size: 16px;
      font-weight: 600;
      line-height: 1.3;
    }
    #info p {
      margin: 4px 0;
      font-size: 13px;
      opacity: 0.8;
    }
    #info .topic-label {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 4px;
      margin-right: 6px;
    }
    #info .score {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
      opacity: 0.7;
    }
    #info .signals {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 8px;
    }
    #info .signal {
      background: rgba(255,255,255,0.1);
      padding: 2px 6px;
      border-radius: 3px;
      font-size: 10px;
      opacity: 0.7;
    }
    #detail {
      position: fixed;
      top: 20px;
      right: 20px;
      background: rgba(0,0,0,0.92);
      padding: 20px;
      border-radius: 8px;
      color: white;
      max-width: 450px;
      max-height: 75vh;
      overflow-y: auto;
      z-index: 100;
    }
    #detail h3 {
      margin: 0 0 12px 0;
      font-size: 16px;
      padding-right: 30px;
      line-height: 1.4;
    }
    #detail .meta {
      font-size: 12px;
      opacity: 0.6;
      margin-bottom: 12px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    #detail .card-text {
      font-size: 13px;
      line-height: 1.6;
      white-space: pre-wrap;
      background: rgba(255,255,255,0.05);
      padding: 12px;
      border-radius: 6px;
      max-height: 400px;
      overflow-y: auto;
    }
    #detail .card-text code {
      background: rgba(255,255,255,0.1);
      padding: 1px 4px;
      border-radius: 3px;
    }
    #detail .close {
      position: absolute;
      top: 12px;
      right: 12px;
      background: none;
      border: none;
      color: white;
      font-size: 22px;
      cursor: pointer;
      opacity: 0.5;
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
    }
    #detail .close:hover {
      opacity: 1;
      background: rgba(255,255,255,0.1);
    }
    #score-legend {
      position: fixed;
      top: 20px;
      right: 20px;
      background: rgba(0,0,0,0.85);
      padding: 12px 16px;
      border-radius: 8px;
      color: white;
      font-size: 12px;
      z-index: 50;
    }
    #score-legend.hidden {
      display: none;
    }
    .score-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 8px;
    }
    .score-gradient {
      width: 100px;
      height: 8px;
      border-radius: 4px;
      background: linear-gradient(to right, #666, #fff);
    }
  `;
  document.head.appendChild(style);

  updateLegend();
  updateInfo(null);
  updateScoreLegend();
}

function updateLegend() {
  const legend = document.getElementById('legend');
  const topics = getTopics();
  
  let html = `<div class="legend-title">
    <span>Project Themes</span>
    <span style="opacity:0.5">${filteredIndices.length}/${projects.length}</span>
  </div>`;
  
  // "All" filter
  html += `
    <div class="legend-item ${currentFilter === 'all' ? 'active' : ''}" data-topic="all">
      <span class="legend-color" style="background:linear-gradient(45deg,#ff6b6b,#4ecdc4,#ffe66d)"></span>
      <span class="legend-label">All Projects</span>
      <span class="legend-count">${projects.length}</span>
    </div>
  `;
  
  topics.forEach(([topicLabel, count]) => {
    const color = getColorForTopic(topicLabel);
    const colorHex = '#' + color.toString(16).padStart(6, '0');
    const isActive = currentFilter === topicLabel;
    
    html += `
      <div class="legend-item ${isActive ? 'active' : ''}" data-topic="${topicLabel}">
        <span class="legend-color" style="background:${colorHex}"></span>
        <span class="legend-label">${topicLabel}</span>
        <span class="legend-count">${count}</span>
      </div>
    `;
  });
  
  legend.innerHTML = html;
  
  // Add click handlers
  legend.querySelectorAll('.legend-item').forEach(item => {
    item.addEventListener('click', () => {
      const topic = item.dataset.topic;
      applyFilter(topic);
    });
  });
}

function updateScoreLegend() {
  const el = document.getElementById('score-legend');
  el.innerHTML = `
    <div>Project Score</div>
    <div class="score-bar">
      <span>5</span>
      <div class="score-gradient"></div>
      <span>11</span>
    </div>
    <div style="opacity:0.5;margin-top:6px;font-size:11px">Larger/brighter = higher score</div>
  `;
}

function updateInfo(index) {
  const info = document.getElementById('info');
  const scoreLegend = document.getElementById('score-legend');
  
  if (index === null || index === -1) {
    scoreLegend.classList.remove('hidden');
    info.innerHTML = `
      <h2>Technical Projects Explorer</h2>
      <p>${projects.length} project conversations • ${getTopics().length} themes</p>
      <p style="margin-top:8px">Hover to preview, click for details</p>
      <p style="opacity:0.5;font-size:11px;margin-top:8px">Click themes in legend to filter</p>
    `;
    return;
  }

  scoreLegend.classList.add('hidden');
  const project = projects[filteredIndices[index]];
  const color = getColorForTopic(project.topic_label);
  const colorHex = '#' + color.toString(16).padStart(6, '0');

  info.innerHTML = `
    <h2>${project.title || 'Untitled'}</h2>
    <p>
      <span class="topic-label" style="background:${colorHex}40;border:1px solid ${colorHex}">${project.topic_label}</span>
      <span class="score">Score: ${project.project_score}/11 • ${project.message_count} msgs</span>
    </p>
    <div class="signals">
      ${project.signals.map(s => `<span class="signal">${s}</span>`).join('')}
    </div>
    <p style="margin-top:10px;opacity:0.5;font-size:11px">Click for full conversation</p>
  `;
}

function showDetail(index) {
  const project = projects[filteredIndices[index]];
  const color = getColorForTopic(project.topic_label);
  const colorHex = '#' + color.toString(16).padStart(6, '0');

  const detail = document.getElementById('detail');
  document.getElementById('score-legend').classList.add('hidden');
  
  // Format card text - highlight code blocks
  let cardText = project.card_text || 'No preview available';
  cardText = cardText
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/```(\w*)\n?([\s\S]*?)```/g, '<pre style="background:rgba(0,0,0,0.3);padding:8px;border-radius:4px;overflow-x:auto;margin:8px 0"><code>$2</code></pre>');

  detail.innerHTML = `
    <button class="close" onclick="document.getElementById('detail').style.display='none';document.getElementById('score-legend').classList.remove('hidden')">&times;</button>
    <h3>${project.title || 'Untitled'}</h3>
    <div class="meta">
      <span style="background:${colorHex}40;padding:2px 8px;border-radius:4px">${project.topic_label}</span>
      <span>Score: ${project.project_score}</span>
      <span>${project.source}</span>
      <span>${project.message_count} messages</span>
      <span>${project.char_count} chars</span>
    </div>
    <div class="card-text">${cardText}</div>
  `;
  detail.style.display = 'block';
}

function onMouseMove(e) {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

  if (!pointsMesh) return;
  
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
