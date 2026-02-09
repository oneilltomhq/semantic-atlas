#!/usr/bin/env node

/**
 * CLI tool to browse project conversations ranked by score
 * Usage: node scripts/view-projects.js [options]
 * 
 * Options:
 *   --top N          Show top N projects (default: all)
 *   --page N         Start at page N (default: 1)
 *   --per-page N     Projects per page (default: 5)
 *   --min-score N    Only show projects with score >= N
 *   --exclude-buildx Filter out BuildX-related conversations
 */

import fs from 'fs';
import readline from 'readline';

// BuildX anchor terms - conversations containing these are filtered with --exclude-buildx
const BUILDX_ANCHORS = [
  'BuildX', 'HouseGroup', 'columnLayout', 'ColumnGroup', 'ModuleGroup',
  'houseId', 'systemId', 'levelTypes', 'GridGroup', 'columnIndex',
  'HouseTransformsGroup', 'HouseLayoutGroup', 'stretchHandle', 'StretchHandle',
  'vanillaColumn', 'dnas', 'houseTypeId', 'ElementBrush', 'ElementGroup',
  'speckleBranchUrl', 'GestureManager', 'OBBMesh', 'GroundCircle', 'ShadowPlane',
  'layoutsDB', 'userDB', 'modulesCache', 'getVanillaModule', 'splitColumns',
  'ifcTag', 'speckleIfcParser', 'createColumnGroups', 'positionedRows',
  'airtable', 'speckle'
];

function isBuildX(project) {
  const text = (project.title + ' ' + project.card_text).toLowerCase();
  return BUILDX_ANCHORS.some(anchor => text.toLowerCase().includes(anchor.toLowerCase()));
}

// Use projects_full.json (full card_text) if available, otherwise technical_projects.json
const dataFile = fs.existsSync('data/projects_full.json') 
  ? 'data/projects_full.json' 
  : 'data/technical_projects.json';
const data = JSON.parse(fs.readFileSync(dataFile, 'utf-8'));
let projects = data.projects.sort((a, b) => b.project_score - a.project_score);

// Parse args
const args = process.argv.slice(2);
let top = null;
let page = 1;
let perPage = 5;
let minScore = 0;
let excludeBuildx = args.includes('--exclude-buildx');

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--top' && args[i + 1]) top = parseInt(args[i + 1]);
  if (args[i] === '--page' && args[i + 1]) page = parseInt(args[i + 1]);
  if (args[i] === '--per-page' && args[i + 1]) perPage = parseInt(args[i + 1]);
  if (args[i] === '--min-score' && args[i + 1]) minScore = parseInt(args[i + 1]);
}

// Filter
if (excludeBuildx) {
  const before = projects.length;
  projects = projects.filter(p => !isBuildX(p));
  console.log(`Filtered ${before - projects.length} BuildX conversations, ${projects.length} remaining\n`);
}
if (minScore > 0) {
  projects = projects.filter(p => p.project_score >= minScore);
}
if (top) {
  projects = projects.slice(0, top);
}

const totalPages = Math.ceil(projects.length / perPage);

function clearScreen() {
  console.clear();
}

function displayPage(pageNum) {
  clearScreen();
  const start = (pageNum - 1) * perPage;
  const end = Math.min(start + perPage, projects.length);
  const pageProjects = projects.slice(start, end);

  console.log(`\n${'='.repeat(80)}`);
  console.log(`  PROJECTS RANKED BY SCORE | Page ${pageNum}/${totalPages} | Showing ${start + 1}-${end} of ${projects.length}`);
  console.log(`${'='.repeat(80)}\n`);

  pageProjects.forEach((p, i) => {
    const rank = start + i + 1;
    // Extract first ~400 chars as preview (skip title lines starting with #)
    const lines = (p.card_text || '').split('\n').filter(l => l.trim() && !l.startsWith('#'));
    const fullPreview = lines.join(' ').replace(/\s+/g, ' ').trim();
    const preview = fullPreview.substring(0, 400);
    
    console.log(`${'─'.repeat(80)}`);
    console.log(`#${rank} | ⭐ ${p.project_score}/11 | ${p.topic_label}`);
    console.log(`📌 ${p.title}`);
    console.log(`🏷️  ${p.signals.join(', ')}`);
    console.log(`📊 ${p.message_count} msgs, ${Math.round(p.char_count/1000)}K chars | ${p.source}`);
    if (preview) console.log(`💬 ${preview}${fullPreview.length > 400 ? '...' : ''}`);
  });

  console.log(`${'='.repeat(80)}`);
  console.log('  [n] next | [p] prev | [g N] goto page N | [v N] view full #N | [q] quit');
  console.log(`${'='.repeat(80)}`);
}

function displayFull(rank) {
  clearScreen();
  const p = projects[rank - 1];
  if (!p) {
    console.log(`Project #${rank} not found`);
    return;
  }

  console.log(`\n${'='.repeat(80)}`);
  console.log(`  PROJECT #${rank} - FULL VIEW`);
  console.log(`${'='.repeat(80)}\n`);
  
  console.log(`ID: ${p.id}`);
  console.log(`Title: ${p.title}`);
  console.log(`Score: ${p.project_score}/11`);
  console.log(`Signals: ${p.signals.join(', ')}`);
  console.log(`Topic: ${p.topic_label}`);
  console.log(`Source: ${p.source}`);
  console.log(`Messages: ${p.message_count} | Chars: ${p.char_count}`);
  console.log(`\n${'─'.repeat(80)}\n`);
  console.log(p.card_text || '(no text)');
  console.log(`\n${'='.repeat(80)}`);
  console.log('  [b] back to list | [q] quit');
  console.log(`${'='.repeat(80)}`);
}

// Interactive mode
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

let currentPage = page;
let viewingFull = false;

function prompt() {
  rl.question('\n> ', (answer) => {
    const cmd = answer.trim().toLowerCase();
    
    if (cmd === 'q') {
      rl.close();
      process.exit(0);
    }
    
    if (viewingFull) {
      if (cmd === 'b') {
        viewingFull = false;
        displayPage(currentPage);
      }
    } else {
      if (cmd === 'n' && currentPage < totalPages) {
        currentPage++;
        displayPage(currentPage);
      } else if (cmd === 'p' && currentPage > 1) {
        currentPage--;
        displayPage(currentPage);
      } else if (cmd.startsWith('g ')) {
        const pageNum = parseInt(cmd.slice(2));
        if (pageNum >= 1 && pageNum <= totalPages) {
          currentPage = pageNum;
          displayPage(currentPage);
        }
      } else if (cmd.startsWith('v ')) {
        const rank = parseInt(cmd.slice(2));
        if (rank >= 1 && rank <= projects.length) {
          viewingFull = true;
          displayFull(rank);
        }
      }
    }
    
    prompt();
  });
}

// Start
displayPage(currentPage);
prompt();
