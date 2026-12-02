'use strict';

const $ = (id) => document.getElementById(id);
const api = window.pt;

const state = {
  config: null,
  scale: 1,
  anim: 'idle',
  askOpen: false,
  lastAsk: null,
  busy: false,
  task: {
    runId: 0,
    phase: 'idle',
    resumePhase: 'idle',
    progress: 0,
    phasePercent: null,
    phaseIndeterminate: true,
    message: '',
    waiting: false,
    cancelRequested: false
  },
  animSource: 'ambient',
  animToken: 0,
  dragging: null,
  ignoring: null,
  onboardingNotice: false,
  dragDepth: 0,
  lastOutDir: null,
  pendingFiles: null,
  lastTranslatedFiles: [],
  modelCatalog: null,
  modelCatalogNotified: '',
  modelCatalogBubble: false
};

let lastMouseClient = { x: -1, y: -1 };

function basename(p) {
  return String(p).split(/[\\/]/).pop();
}

function pathExtension(p) {
  const match = basename(p).match(/\.[^.]+$/);
  return match ? match[0].toLowerCase() : '';
}
