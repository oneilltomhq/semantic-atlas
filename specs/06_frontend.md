# Frontend Visualization Specification

## Overview

Interactive 3D visualization of conversation embeddings using Three.js with WebGPU renderer. The frontend consumes the backend API and provides exploration, filtering, and inspection capabilities.

## Technology Stack

| Component | Technology |
|-----------|------------|
| Build tool | Vite |
| 3D Engine | Three.js (r170+) |
| Renderer | WebGPU (fallback: WebGL2) |
| State | Vanilla JS (or lightweight store if needed) |
| Styling | Plain CSS (no framework) |

## Core UX

### Primary Interaction Flow

1. **Load**: Fetch points and topics from API on startup
2. **Explore**: Orbit, zoom, pan the 3D point cloud
3. **Hover**: See tooltip with conversation title/date/provider
4. **Click**: Open detail panel with full conversation
5. **Filter**: Use sidebar to narrow by topic/provider/date
6. **Toggle**: Check/uncheck topics in legend to show/hide

### Viewport Layout

```
┌────────────────────────────────────────────────────────────┐
│  ┌─────────────┐                        ┌───────────────┐  │
│  │   Info/     │                        │    Detail     │  │
│  │   Tooltip   │                        │    Panel      │  │
│  │   (hover)   │                        │   (clicked)   │  │
│  └─────────────┘                        │               │  │
│                                         │               │  │
│                    3D SCENE             │               │  │
│                                         │               │  │
│                                         │               │  │
│  ┌─────────────┐                        │               │  │
│  │   Legend    │                        │               │  │
│  │   (topics)  │                        └───────────────┘  │
│  │   ☑ Topic 1 │                                           │
│  │   ☑ Topic 2 │      ┌─────────────────────────┐          │
│  │   ☐ Topic 3 │      │     Slider / Filters    │          │
│  └─────────────┘      └─────────────────────────┘          │
└────────────────────────────────────────────────────────────┘
```

---

## Component Breakdown

### 1. SceneCanvas (`scene/SceneCanvas.js`)

Main Three.js scene setup.

**Responsibilities**:
- Initialize WebGPU renderer (with WebGL2 fallback)
- Set up camera (PerspectiveCamera, initial position)
- Configure OrbitControls
- Handle window resize
- Animation loop

**Props/Config**:
```javascript
{
  backgroundColor: 0x0a0a0f,
  cameraFov: 60,
  cameraNear: 0.1,
  cameraFar: 1000,
  initialCameraPosition: [0, 0, 30],
  enableDamping: true,
  dampingFactor: 0.05
}
```

### 2. PointCloud (`components/PointCloud.js`)

Renders conversation points as 3D objects.

**Responsibilities**:
- Create geometry from points data
- Handle point visibility (filtered/unfiltered)
- Update colors based on topic
- Support hover/click picking via raycaster

**Implementation Options**:

**Option A: THREE.Points** (current, simple)
```javascript
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

const material = new THREE.PointsMaterial({
  size: 0.15,
  vertexColors: true,
  sizeAttenuation: true,
  transparent: true,
  opacity: 0.85,
});

const points = new THREE.Points(geometry, material);
```

**Option B: InstancedMesh** (recommended upgrade)
```javascript
// Better visual quality, still performant at 10k+ points
const baseGeometry = new THREE.IcosahedronGeometry(0.08, 1);
const material = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.8,
  metalness: 0.2,
});

const mesh = new THREE.InstancedMesh(baseGeometry, material, count);

// Set per-instance transforms and colors
const matrix = new THREE.Matrix4();
const color = new THREE.Color();

points.forEach((p, i) => {
  matrix.setPosition(p.x, p.y, p.z);
  mesh.setMatrixAt(i, matrix);
  color.set(getColorForTopic(p.topic_id));
  mesh.setColorAt(i, color);
});
```

**Filtering Behavior**:
- Hidden points: Set scale to 0 or alpha to 0
- Alternative: Rebuild geometry with only visible points

### 3. Legend (`components/Legend.js`)

Topic list with checkboxes for filtering.

**Responsibilities**:
- Display all topics with color swatches
- Show conversation count per topic
- Toggle visibility via checkboxes
- Emit filter change events

**HTML Structure**:
```html
<div id="legend">
  <div class="legend-title">Topics</div>
  <div class="legend-item" data-topic="0">
    <input type="checkbox" checked class="legend-checkbox">
    <span class="legend-color" style="background:#4285f4"></span>
    <span class="legend-label">Programming / Python</span>
    <span class="legend-count">342</span>
  </div>
  <!-- ... -->
  <div class="legend-actions">
    <button id="select-all">All</button>
    <button id="select-none">None</button>
  </div>
</div>
```

**Interactions**:
- Click checkbox → toggle topic visibility
- Click label → scroll to first conversation of topic (optional)
- Hover → highlight points of that topic (optional)

### 4. FilterPanel (`components/FilterPanel.js`)

Additional filter controls.

**Responsibilities**:
- Topic level slider (10 → 25 → 50 → leaf)
- Provider checkboxes (ChatGPT, Claude, Gemini)
- Date range picker
- Search input (future)

**HTML Structure**:
```html
<div id="filter-panel">
  <div class="filter-section">
    <label>Topic Granularity</label>
    <input type="range" id="level-slider" min="0" max="3" value="2">
    <span id="level-label">50 Topics</span>
  </div>
  
  <div class="filter-section">
    <label>Providers</label>
    <label><input type="checkbox" checked value="chatgpt"> ChatGPT</label>
    <label><input type="checkbox" checked value="claude"> Claude</label>
    <label><input type="checkbox" checked value="gemini"> Gemini</label>
  </div>
  
  <div class="filter-section">
    <label>Date Range</label>
    <input type="date" id="date-from">
    <input type="date" id="date-to">
  </div>
</div>
```

### 5. Tooltip (`components/Tooltip.js`)

Hover info display.

**Responsibilities**:
- Show on hover over point
- Display: title, provider, date, topic
- Follow mouse or fixed position
- Hide when not hovering

**Content**:
```html
<div id="tooltip">
  <h3>Python debugging help</h3>
  <p class="meta">ChatGPT • Jan 15, 2024</p>
  <p class="topic">Programming / Debugging</p>
  <p class="hint">Click for details</p>
</div>
```

### 6. ConversationDrawer (`components/ConversationDrawer.js`)

Full conversation detail panel.

**Responsibilities**:
- Slide in from right on click
- Fetch full conversation from API
- Display all messages
- Close button
- Navigate to neighbors (optional)

**Content**:
```html
<div id="drawer" class="open">
  <button class="close">&times;</button>
  <h2>Python debugging help</h2>
  <div class="meta">
    ChatGPT • gpt-4 • Jan 15, 2024
    <span class="topic-badge">Programming / Debugging</span>
  </div>
  <div class="messages">
    <div class="message user">
      <div class="role">User</div>
      <div class="content">I'm getting a KeyError...</div>
    </div>
    <div class="message assistant">
      <div class="role">Assistant</div>
      <div class="content">Let me help you debug...</div>
    </div>
  </div>
</div>
```

---

## State Management

Keep state minimal and in a central store:

```javascript
// state/store.js
const state = {
  // Data
  points: [],           // All points from API
  topics: [],           // Topic list with labels
  
  // Filters
  currentLevel: '50',
  visibleTopics: new Set(),      // Topic IDs to show
  visibleProviders: new Set(['chatgpt', 'claude', 'gemini']),
  dateRange: { from: null, to: null },
  
  // UI
  hoveredPointId: null,
  selectedPointId: null,
  drawerOpen: false,
  
  // Derived
  get filteredPoints() {
    return this.points.filter(p => 
      this.visibleTopics.has(p.topic_id) &&
      this.visibleProviders.has(p.provider) &&
      (!this.dateRange.from || p.created_at >= this.dateRange.from) &&
      (!this.dateRange.to || p.created_at <= this.dateRange.to)
    );
  }
};
```

---

## API Integration

```javascript
// api/client.js
const API_BASE = 'http://localhost:8000';

export async function fetchPoints(level = '50') {
  const res = await fetch(`${API_BASE}/points?level=${level}`);
  return res.json();
}

export async function fetchTopics(level = '50') {
  const res = await fetch(`${API_BASE}/topics?level=${level}`);
  return res.json();
}

export async function fetchConversation(id) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(id)}`);
  return res.json();
}

export async function fetchStats() {
  const res = await fetch(`${API_BASE}/stats`);
  return res.json();
}
```

---

## Color Scheme

```javascript
// Extended palette for topics (30 colors)
const COLORS = [
  0x4285f4, 0xea4335, 0xfbbc04, 0x34a853, 0xff6d01,
  0x46bdc6, 0x7baaf7, 0xf07b72, 0xfcd04f, 0x5bb974,
  0xffa726, 0x78909c, 0xab47bc, 0x26a69a, 0xec407a,
  0x8d6e63, 0x5c6bc0, 0x29b6f6, 0x66bb6a, 0xffca28,
  0xff7043, 0x9575cd, 0x4db6ac, 0xf06292, 0xaed581,
  0x4dd0e1, 0xba68c8, 0x81c784, 0xffb74d, 0x64b5f6,
];

const NOISE_COLOR = 0x333333;  // Unclustered
const BACKGROUND = 0x0a0a0f;   // Dark mode
```

---

## Styling Guide

```css
/* Base */
:root {
  --bg-primary: #0a0a0f;
  --bg-secondary: rgba(0, 0, 0, 0.85);
  --text-primary: #ffffff;
  --text-secondary: rgba(255, 255, 255, 0.7);
  --text-muted: rgba(255, 255, 255, 0.5);
  --border: rgba(255, 255, 255, 0.1);
  --radius: 8px;
}

/* Panels */
.panel {
  background: var(--bg-secondary);
  border-radius: var(--radius);
  padding: 16px;
  color: var(--text-primary);
  font-family: system-ui, sans-serif;
}

/* Legend specific */
#legend {
  position: fixed;
  bottom: 80px;
  left: 20px;
  max-height: 60vh;
  overflow-y: auto;
  min-width: 200px;
  max-width: 280px;
}

/* Drawer */
#drawer {
  position: fixed;
  top: 0;
  right: 0;
  width: 400px;
  height: 100vh;
  transform: translateX(100%);
  transition: transform 0.3s ease;
}
#drawer.open {
  transform: translateX(0);
}
```

---

## Performance Targets

| Metric | Target |
|--------|--------|
| Initial load | < 2 seconds |
| 60 FPS | At 10k points |
| Filter update | < 100ms |
| Hover response | < 16ms |

**Optimizations**:
- Use BufferGeometry with typed arrays
- Batch attribute updates
- Debounce filter changes (100ms)
- Lazy load conversation details
- Consider LOD for very large datasets

---

## Accessibility

- Keyboard navigation for legend checkboxes
- Screen reader labels for controls
- Focus indicators on interactive elements
- Sufficient color contrast in UI

---

## Legacy Reference

Behaviors to preserve from `legacy/three-app/src/main.js`:

| Feature | Lines | Notes |
|---------|-------|-------|
| Camera setup | 82-94 | Keep FOV, damping settings |
| Point material | 148-155 | Size, opacity values |
| Raycaster threshold | 101 | 0.3 works well |
| Color mapping | 160-178 | Topic → color logic |
| Legend generation | 202-242 | Structure and styling |
| Hover behavior | 490-511 | Cursor change, info update |
| Click behavior | 513-517 | Detail panel trigger |
