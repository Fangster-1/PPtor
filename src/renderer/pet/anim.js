'use strict';

const STAGE_ANIM = {
  parse: 'parsing',
  lang: 'parsing',
  chunk: 'parsing',
  translate: 'translating',
  export: 'exporting',
  print: 'exporting',
  archive: 'exporting',
  skip: 'waiting',
  'paper-error': 'failed'
};

const TASK_ANIMS = new Set([
  'parsing',
  'translating',
  'exporting',
  'waiting',
  'failed',
  'cancelled',
  'jumping'
]);

function setAnim(name, opts = {}) {

  if (state.busy && state.animSource === 'task' && opts.source !== 'task') return false;
  if (state.anim === name && !opts.restart) return true;

  state.anim = name;
  state.animSource = opts.source || (TASK_ANIMS.has(name) ? 'task' : 'ambient');
  state.animToken += 1;
  $('sprite').dataset.anim = name;

  if (name === 'jumping' || name === 'complete') {
    const token = state.animToken;
    setTimeout(() => {
      if ((state.anim === 'jumping' || state.anim === 'complete') && state.animToken === token && !state.busy) {
        setAnim('idle', { source: 'ambient' });
      }
    }, 600);
  }
  return true;
}

function onVisibilityChange() {

  document.documentElement.classList.toggle('window-hidden', document.visibilityState === 'hidden');
}

function restoreAmbientAnimation() {
  if (state.busy) return;
  setAnim('idle', { source: 'ambient' });
}

function playPetting() {
  $('pet').classList.add('pet-petted');
  setTimeout(() => $('pet').classList.remove('pet-petted'), 360);

  if (state.busy) return;
  setAnim('petting', { source: 'interaction', restart: true });
  const token = state.animToken;
  setTimeout(() => {
    if (!state.busy && state.animToken === token) restoreAmbientAnimation();
  }, 720);
}
