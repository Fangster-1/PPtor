'use strict';

function beginTask(files) {
  state.busy = true;
  clearInterval(state.task.elapsedTimer);
  state.task = {
    runId: state.task.runId + 1,
    phase: 'prepare',
    resumePhase: 'prepare',
    progress: 0,
    phasePercent: null,
    phaseIndeterminate: true,
    message: files.length > 1 ? `准备处理 ${files.length} 篇论文…` : '准备处理论文…',
    waiting: false,
    cancelRequested: false,
    startedAt: Date.now(),
    elapsedTimer: null
  };
  state.task.elapsedTimer = setInterval(updateElapsedUI, 1000);
  updateElapsedUI();
  $('pet').classList.add('is-busy');
  $('dropVeil').classList.remove('is-busy');
  return state.task.runId;
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const parts = [Math.floor(minutes / 60), minutes % 60, seconds % 60];
  return parts.slice(parts[0] ? 0 : 1).map((part) => String(part).padStart(2, '0')).join(':');
}

function updateElapsedUI() {
  const el = $('progressElapsed');
  if (el) el.textContent = formatElapsed(Date.now() - state.task.startedAt);
}

function taskIsActive(runId) {
  return state.busy && state.task.runId === runId;
}

function setTaskAnimation(name, restart = false) {
  return setAnim(name, { source: 'task', restart });
}

function markTaskProgress(e) {
  if (!state.busy || !e) return;
  const previousPhase = state.task.phase;
  if (state.task.waiting) {

    if (e.stage) state.task.resumePhase = e.stage;
  } else {
    state.task.phase = e.stage || state.task.phase;
    state.task.resumePhase = state.task.phase;
  }
  if (Number.isFinite(e.percent)) state.task.progress = Math.max(0, Math.min(100, e.percent));
  if (e.phaseChanged || (e.stage && e.stage !== previousPhase)) {
    state.task.phasePercent = null;
    state.task.phaseIndeterminate = true;
  }
  if (Number.isFinite(e.phasePercent)) {
    state.task.phasePercent = Math.max(0, Math.min(100, e.phasePercent));
    state.task.phaseIndeterminate = false;
  } else if (e.phaseIndeterminate) {
    state.task.phasePercent = null;
    state.task.phaseIndeterminate = true;
  }
  state.task.message = e.message || state.task.message;
  if (!state.task.waiting && e.stage && STAGE_ANIM[e.stage]) {
    const next = STAGE_ANIM[e.stage];
    setTaskAnimation(next, state.anim !== next);
  }
  updateStatusUI();
}

function updateStatusUI() {
  const label = {
    prepare: '准备中',
    parsing: '解析中',
    translating: '翻译中',
    exporting: '整理译文',
    parse: '解析中',
    lang: '判断语种',
    chunk: '整理结构',
    translate: '翻译中',
    export: '整理译文',
    print: '导出 PDF',
    archive: '归档中',
    waiting: '等你确认',
    done: '已完成',
    cancelling: '正在取消…',
    cancelled: '已取消',
    error: '失败'
  }[state.task.phase] || '工作中';
  const el = $('progressState');
  if (el) el.textContent = label;
  const phaseLabel = $('phaseLabel');
  if (phaseLabel) phaseLabel.textContent = `当前阶段 · ${label}`;
  const phaseText = $('phasePercent');
  if (phaseText) {
    phaseText.textContent = state.task.phaseIndeterminate || !Number.isFinite(state.task.phasePercent)
      ? '处理中…'
      : `${Math.round(state.task.phasePercent)}%`;
  }
  const phaseBar = $('phaseBar');
  if (phaseBar) phaseBar.classList.toggle('is-indeterminate', state.task.phaseIndeterminate || !Number.isFinite(state.task.phasePercent));
  const phaseFill = $('phaseBarFill');
  if (phaseFill && Number.isFinite(state.task.phasePercent)) phaseFill.style.width = `${state.task.phasePercent}%`;
  const overall = $('overallPercent');
  if (overall) overall.textContent = `${Math.round(state.task.progress || 0)}%`;
  const cancel = $('cancelJob');
  if (cancel) {
    cancel.disabled = !state.busy || state.task.cancelRequested;
    cancel.textContent = state.task.cancelRequested ? '正在取消…' : '取消';
  }
  $('progress')?.classList.toggle('is-cancelling', !!state.task.cancelRequested);
}

function restoreTaskProgress() {
  if (!state.busy) return;
  showProgress(state.task.progress, state.task.message, { keepBubble: true });
  state.task.waiting = false;
  state.askOpen = false;
  state.task.phase = state.task.resumePhase || state.task.phase;
  const next = STAGE_ANIM[state.task.phase] || 'translating';
  setTaskAnimation(next, state.anim !== next);
  $('progress')?.classList.remove('has-prompt');
}

async function requestCancel() {
  if (!state.busy || state.task.cancelRequested) return;
  state.task.cancelRequested = true;

  state.task.phase = 'cancelling';
  state.task.message = '正在停止当前任务…';
  setTaskAnimation('cancelled', true);
  showProgress(state.task.progress, state.task.message, { keepBubble: true });
  updateStatusUI();
  try {
    await api.cancelJob(state.task.jobId);
  } catch {

  }
}

function showCancelled(partial) {
  state.task.phase = 'cancelled';
  state.task.message = '已取消';
  updateStatusUI();
  setAnim('cancelled', { source: 'task', restart: true });
  const doneCount = Array.isArray(partial) ? partial.length : 0;
  const texts = doneCount
    ? [`已取消。这次先停在这里，已完成 ${doneCount} 篇可直接查看，剩余的可重新拖入继续。`]
    : ['这次先停在这里，已经生成的文件不会被覆盖。'];
  const actions = [];
  if (doneCount && state.lastOutDir) {
    actions.push({ label: '打开文件夹', variant: 'primary', onClick: () => api.openPath(state.lastOutDir) });
  }
  actions.push({ label: '知道了', variant: actions.length ? 'ghost' : 'primary', onClick: () => { hideBubble(); restoreAmbientAnimation(); } });
  renderBubble({ title: '已取消', texts, actions, taskDialog: true });
}

function finishTask({ keepVisible = false } = {}) {
  clearInterval(state.task.elapsedTimer);
  state.task.elapsedTimer = null;
  state.busy = false;
  state.task.waiting = false;
  state.askOpen = false;
  state.lastAsk = null;
  $('pet').classList.remove('is-busy');
  $('progress')?.classList.remove('has-prompt', 'is-cancelling');
  if (!keepVisible) hideProgress();
}

function onCancelJobClick(e) {
  e.preventDefault();
  requestCancel();
}

function promptModelReconfigure(files) {
  state.pendingFiles = Array.isArray(files) && files.length ? files.slice() : null;
  setAnim('failed', { source: 'task', restart: true });
  showForm({
    title: '模型名已失效',
    text: state.modelCatalog?.message || '当前模型名不在接口返回的模型列表中，请重新配置模型后再翻译。',
    fields: [],
    submitLabel: '重新配置模型',
    onSubmit: () => {
      hideBubble();
      wizardTranslate(false);
    },
    onCancel: () => {
      state.pendingFiles = null;
      hideBubble();
      setAnim('idle');
    }
  });
}

async function startTranslate(files, force, reformat = false, retryIncomplete = false) {
  try {
    const result = await api.startJob({ files, force, reformat, retryIncomplete });
    if (result.jobId) onJobResult(result);
    if (!result.jobId) {
      if (result.code === 'NO_API_KEY') promptSetup(files);
      else if (result.code === 'MODEL_NAME_INVALID') promptModelReconfigure(files);
      else if (!result.ok) say(result.message || '任务无法开始', 5000);
    }
  } catch (error) { say(error.message || '任务无法开始', 5000); }
}

function onJobResult(res) {
  if (!state.busy || (res.jobId && state.task.jobId !== res.jobId)) return;
  const files = state.task.files || [];
  const cancelled = state.task.cancelRequested || (res && (res.message === '已取消' || res.cancelled));

  finishTask();

  if (cancelled) {
    const partial = (res && res.partialResults) || [];
    if (partial.length) {
      state.lastOutDir = (partial.find((r) => r.outDir) || {}).outDir || state.lastOutDir;
    }
    showCancelled(partial);
    return;
  }

  if (res && Array.isArray(res.results)) {
    state.lastOutDir = (res.results.find((r) => r.outDir) || {}).outDir || null;
    state.lastTranslatedFiles = (Array.isArray(files) ? files : [files]).slice();
    api.saveConfig({ lastFiles: state.lastTranslatedFiles }).catch(() => {});
    const jumpAnim = res.failed ? 'failed' : 'jumping';
    setAnim(jumpAnim, { source: 'task', restart: true });

    showBatchResult(res);
    return;
  }

  if (res && res.code === 'NO_API_KEY') {
    promptSetup(files);
    return;
  }

  if (res && res.code === 'MODEL_NAME_INVALID') {
    promptModelReconfigure(files);
    return;
  }

  setAnim('failed', { source: 'task', restart: true });
  showForm({
    title: '出了点问题',
    text: (res && res.message) || '未知错误',
    fields: [],
    submitLabel: '知道了',
    onSubmit: () => {
      hideBubble();
      setAnim('idle');
    }
  });
}

function onProgress(e) {
  if (!e) return;
  if (e.stage === 'queued') {
    const label = $('progressText');
    if (label) label.textContent = e.message;
    return;
  }
  if (e.jobId && e.jobId !== state.task.jobId) {
    beginTask(e.files || [e.fileName || '论文']);
    state.task.jobId = e.jobId;
    state.task.files = e.files || [];
  }
  if (!state.busy) return;
  if (e.stage === 'error') {
    if (state.task.cancelRequested || /已取消|cancel/i.test(String(e.message || ''))) {
      state.task.phase = 'cancelled';
      state.task.message = '正在停止当前任务…';
      setTaskAnimation('cancelled', true);
    } else {
      state.task.phase = 'error';
      state.task.message = e.message || '任务失败';
      setTaskAnimation('failed', true);
    }
    updateStatusUI();
    return;
  }

  state.task.phase = e.stage || state.task.phase;
  state.task.message = e.message || state.task.message;
  state.task.progress = Number.isFinite(e.percent) ? e.percent : state.task.progress;
  state.task.phasePercent = Number.isFinite(e.phasePercent) ? e.phasePercent : null;
  state.task.phaseIndeterminate = !!e.phaseIndeterminate;

  const next = STAGE_ANIM[state.task.phase] || 'translating';
  setTaskAnimation(next, state.anim !== next);

  showProgress(state.task.progress, state.task.message, { keepBubble: true });
  updateStatusUI();
}

function showBatchResult(res) {
  const elapsed = formatElapsed(res.elapsedMs || 0);
  const done = (res.results || []).filter((r) => !r.skipped && r.outDir);

  const texts = [];
  if (res.segmentFailures) texts.push(`有 ${res.segmentFailures} 段未通过翻译检查，已保留原文。重新拖入后可选择补译，复用通过检查的缓存。`);
  if (res.parseWarningCount) texts.push(`有 ${res.parseWarningCount} 项解析提示，请对照原文检查。`);

  if (done.length) {
    const isAllReExport = done.every((r) => r.isReExport);
    const anyReExport = done.some((r) => r.isReExport);
    if (isAllReExport) {
      texts.push(`已导出 ${done.length} 篇 · ${elapsed} · 0 Token`);
    } else if (anyReExport) {
      texts.push(`完成 ${done.length} 篇 · ${elapsed}（含免重翻）`);
    } else {
      texts.push(`完成 ${done.length} 篇 · ${elapsed}`);
    }
    const timed = done.filter((r) => r.stats?.timingsMs);
    if (timed.length) {
      const sum = (key) => timed.reduce((total, r) => total + (r.stats.timingsMs[key] || 0), 0);
      texts.push(`解析 ${formatElapsed(sum('parse'))} · 模型 ${formatElapsed(sum('translate'))} · 导出 ${formatElapsed(sum('export'))}`);
    }
    if (done.length === 1) texts.push(`《${done[0].title || done[0].sourceName || done[0].name}》`);
  } else {
    texts.push(`${res.skipped ? '沿用已有译文' : '这次没吃成'} · ${elapsed}`);
  }

  if (res.skipped) {
    const extra = res.skippedNonEnglish ? `，其中 ${res.skippedNonEnglish} 篇非英文` : '';
    texts.push(`跳过 ${res.skipped} 篇${extra}。`);
  }
  if (res.failed) {
    texts.push(`失败 ${res.failed} 篇：`);
    for (const failure of (res.failures || []).slice(0, 2)) {
      texts.push(`${failure.name}\n${failure.message || '未知错误'}`);
    }
    if (res.failed > 2) texts.push(`另有 ${res.failed - 2} 篇失败`);
  }

  const actions = [];

  if (done.length) {
    const first = done[0];
    actions.push({
      label: done.length > 1 ? '打开首篇' : '打开译文',
      variant: 'primary',
      onClick: () => {
        const files = first.files || [];
        const translated = files.find(
          (f) => /\.pdf$/i.test(f.path) && !/原文-/.test(basename(f.path))
        );
        api.openPath(translated ? translated.path : first.outDir);
      }
    });
    actions.push({
      label: done.length > 1 ? '文档库' : '文件夹',
      onClick: () => api.openPath(first.outDir)
    });
  } else {
    actions.push({
      label: '知道了',
      variant: 'primary',
      onClick: () => {
        hideBubble();
        hideProgress();
        setAnim('idle');
      }
    });
  }

  if (!res.succeeded && done.length) {
    actions.push({ label: '收起', onClick: () => { hideBubble(); hideProgress(); setAnim('idle'); } });
  }

  renderBubble({
    title: res.failed ? (done.length ? '部分翻译失败' : '翻译失败') : res.segmentFailures ? '部分内容未译' : '任务完成',
    texts,
    actions,
    taskDialog: true
  });
}
