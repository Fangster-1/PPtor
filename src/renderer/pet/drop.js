'use strict';

function onDragEnter(e) {
  e.preventDefault();
  state.dragDepth += 1;
  $('dropVeil').classList.remove('is-hidden');
  $('dropVeil').classList.toggle('is-busy', state.busy);
  $('dropVeilText').textContent = state.busy ? '当前任务进行中…' : '松手，我吃掉它';
  if (!state.busy) setAnim('waving', { source: 'interaction', restart: true });
}

function onDragOver(e) {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
}

function onDragLeave(e) {
  e.preventDefault();
  state.dragDepth -= 1;
  if (state.dragDepth > 0) return;

  state.dragDepth = 0;
  $('dropVeil').classList.add('is-hidden');
  if (!state.busy) restoreAmbientAnimation();
}

function onDrop(e) {
  e.preventDefault();
  state.dragDepth = 0;
  $('dropVeil').classList.add('is-hidden');

  const list = (e.dataTransfer && e.dataTransfer.files) || [];
  if (!list.length) return;

  const paths = [];

  for (const file of list) {
    let p = '';
    try {
      p = api.getFilePath(file);
    } catch {

    }
    if (!p) {
      const uri = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/)[0];
      if (uri.startsWith('file:')) {
        try {
          p = decodeURIComponent(new URL(uri).pathname).replace(/^\//, '').replace(/\//g, '\\');
        } catch {

        }
      }
    }
    if (!p) continue;

    paths.push(p);
  }

  if (paths.length) handleDroppedPaths(paths);
}

async function handleDroppedPaths(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  const pdfs = unique.filter((p) => pathExtension(p) === '.pdf');
  const unsupported = unique.filter((p) => pathExtension(p) !== '.pdf');

  if (state.busy) {
    if (pdfs.length) void startTranslate(pdfs, false);
    return;
  }

  if (!pdfs.length) {
    const noExt = unsupported.filter((p) => !pathExtension(p));
    if (noExt.length) {
      say('请把 PDF 文件拖给我，文件夹我吃不下。', 5000);
      return;
    }
    if (unsupported.length) teaseNonPdf(unsupported[0]);
    return;
  }

  handleFiles(pdfs);
}

function handleNonPdfDrop(paths) {
  return handleDroppedPaths(paths);
}

const JUNK_REPLIES = [
  '{name}\n\n我嚼了一下……这是 {ext}，不是 PDF。硌牙。（吐出来）',
  '{name}\n\n呸。我要的是论文 PDF，你给我 {ext}。退给你。',
  '{name}\n\n（咔嚓）（沉默）……这个不能吃，还你。我只消化论文 PDF。',
  '{name}\n\n尝出来了，是 {ext}。我挑食，谢谢。'
];

let teasing = false;

function teaseNonPdf(filePath) {
  if (teasing || state.busy) return;
  const runIdAtEntry = state.task.runId;
  teasing = true;

  const name = basename(filePath);
  const extMatch = name.match(/\.[^.]+$/);
  const ext = extMatch ? extMatch[0].slice(1).toUpperCase() : '未知格式';
  const tpl = JUNK_REPLIES[Math.floor(Math.random() * JUNK_REPLIES.length)];
  const text = tpl.replace('{name}', name).replace('{ext}', ext);

  setAnim('waving', { restart: true });
  say('唔…这是什么味道？', 900);

  setTimeout(() => {
    if (!teasing) return;
    if (state.busy || state.task.runId !== runIdAtEntry) { teasing = false; return; }
    setAnim('running', { restart: true });
  }, 950);

  setTimeout(() => {
    if (!teasing) return;
    if (state.busy || state.task.runId !== runIdAtEntry) { teasing = false; return; }
    setAnim('failed', { restart: true });
    renderBubble({
      title: '呸！',
      texts: [text],
      actions: [
        {
          label: '知道了',
          variant: 'primary',
          onClick: () => {
            hideBubble();
            setAnim('idle');
          }
        },
        {
          label: '再试一次',
          onClick: () => {
            hideBubble();
            setAnim('idle');
            say('把 PDF 拖到我身上就行。', 4500);
          }
        }
      ]
    });
    teasing = false;
  }, 1900);
}

async function onPaste(e) {

  const bubbleEl = document.getElementById('bubble');
  if (bubbleEl && !bubbleEl.classList.contains('is-hidden') && bubbleEl.querySelector('input, textarea')) {
    return;
  }

  const t = e && e.target;
  const tag = t && t.tagName;
  if (t && (tag === 'INPUT' || tag === 'TEXTAREA' || t.isContentEditable)) return;

  if (e && e.preventDefault) e.preventDefault();
  if (state.busy) {
    say('正在翻译中，稍等…', 2500);
    return;
  }

  const r = await api.readClipboardFiles(['.pdf']);
  if (r.ok && r.ok.length) {
    handleDroppedPaths(r.ok);
    return;
  }
  say('剪贴板里没有 PDF。先在资源管理器里 Ctrl+C 复制文件，再按 Ctrl+V。', 4500);
}

function complain(message) {
  setAnim('failed', { restart: true });
  say(message, 4000);
  setTimeout(() => {
    if (!state.busy) setAnim('idle');
  }, 4300);
}

function promptSetup(files) {
  state.pendingFiles = files && files.length ? [...files] : null;
  setAnim('waving', { restart: true });
  showForm({
    title: '还没配翻译模型',
    text: '翻译需要大模型 API Key。配好就接着翻这几篇。',
    fields: [],
    submitLabel: '现在配置',
    onSubmit: () => wizardTranslate(false),
    onCancel: () => {
      state.pendingFiles = null;
      setAnim('idle');
    }
  });
}

async function handleFiles(files) {
  dismissOnboardingNotice();
  if (state.busy) {
    void startTranslate([...new Set(files)], false);
    return;
  }

  const unique = [...new Set(files)];

  if (needsSetup()) {
    promptSetup(unique);
    return;
  }

  let checks = [];
  try {
    checks = await api.checkRegistry(unique);
  } catch {

  }

  const dup = checks.filter((c) => c.translated);
  const fresh = unique.filter((f) => !dup.some((d) => d.file === f));

  if (!dup.length) {
    startTranslate(unique, false);
    return;
  }

  showDupDialog(unique, dup, fresh);
}

function formatLabelName(fmt) {
  const f = String(fmt || '').toLowerCase().trim();
  if (f === 'pdf') return 'PDF';
  if (f === 'docx' || f === 'word') return 'Word';
  if (f === 'md' || f === 'markdown') return 'Markdown';
  if (f === 'html') return 'HTML';
  return f.toUpperCase();
}

function showDupDialog(all, dup, fresh) {
  const incomplete = dup.filter(d => d.failedSegments > 0);
  const outputsDeletedList = dup.filter((d) => d.outputsDeleted && d.hasBundle);
  const canReExport = dup.filter((d) => !d.outputsDeleted && Array.isArray(d.missingFormats) && d.missingFormats.length > 0 && d.hasBundle);
  const needsRetypeset = dup.filter((d) => d.needsRetypeset && d.canRetypeset);
  const cannotRetypeset = dup.filter((d) => d.needsRetypeset && !d.canRetypeset);

  const lines = [];
  for (const d of dup) {
    if (d.outputsDeleted && d.hasBundle) {
      lines.push(`· ${basename(d.file)}\n  译文文档已被删除（本地备份完好）\n  是否需要重新生成译文文档？无需重新翻译。`);
    } else {
      const existing = (d.existingFormats || []).map(formatLabelName).join('、') || '已有格式';
      const missing = (d.missingFormats || []).map(formatLabelName).join('、');
      if (missing && d.hasBundle) {
        lines.push(`· ${basename(d.file)}\n  已生成：${existing}；未生成：${missing}`);
      } else if (existing) {
        lines.push(`· ${basename(d.file)}（已生成：${existing}）`);
      } else {
        lines.push(`· ${basename(d.file)}`);
      }
    }
  }

  if (outputsDeletedList.length > 0) {
    lines.push('可直接从本地备份重新生成译文文档，无需重新翻译！');
  } else if (canReExport.length > 0) {
    const allMissing = [...new Set(canReExport.flatMap((d) => d.missingFormats || []))];
    const missingText = allMissing.map(formatLabelName).join('、');
    lines.push(`检测到勾选了新格式【${missingText}】，可直接使用已有译文极速导出，无需重新翻译。`);
  }
  if (needsRetypeset.length > 0) {
    lines.push('检测到输出内容已修改，可使用已有译文按新设置重新排版（0 Token，不重新翻译）。');
  }
  if (cannotRetypeset.length > 0) {
    lines.push('旧版快照缺少新内容模式所需的数据；这部分如需切换单语/双语，必须强行重翻一次。');
  }

  if (fresh.length) lines.push(`另有 ${fresh.length} 篇新论文。`);
  if (incomplete.length) lines.push(`有 ${incomplete.length} 篇仍含未译内容。补译会重新解析论文并复用通过检查的翻译缓存，只有未命中的段落需要调用模型。`);

  const actions = [];

  if (incomplete.length) actions.push({
    label: `补译未完成的 ${incomplete.length} 篇`,
    variant: 'primary',
    onClick: () => startTranslate(incomplete.map(d => d.file), false, false, true)
  });

  if (needsRetypeset.length > 0) {
    actions.push({
      label: '按新设置重新排版（0 Token）',
      variant: 'primary',
      onClick: () => startTranslate(needsRetypeset.map((d) => d.file), false, true)
    });
  } else if (outputsDeletedList.length > 0) {
    actions.push({
      label: '重新生成译文文档（无需重翻）',
      variant: 'primary',
      onClick: () => startTranslate(all, false)
    });
  } else if (canReExport.length > 0) {
    const allMissing = [...new Set(canReExport.flatMap((d) => d.missingFormats || []))];
    const missingText = allMissing.map(formatLabelName).join('、');
    actions.push({
      label: `补出【${missingText}】（无需重翻）`,
      variant: 'primary',
      onClick: () => startTranslate(all, false)
    });
  } else if (fresh.length) {
    actions.push({
      label: `只翻新的 ${fresh.length} 篇`,
      variant: 'primary',
      onClick: () => startTranslate(fresh, false)
    });
  } else {
    actions.push({
      label: '知道了',
      variant: 'primary',
      onClick: () => {
        hideBubble();
        setAnim('idle');
      }
    });
  }

  actions.push({
    label: outputsDeletedList.length > 0 ? '重新翻译' : '强行重翻',
    onClick: () => startTranslate(all, true)
  });
  if (outputsDeletedList.length > 0 || canReExport.length > 0 || fresh.length) {
    actions.push({
      label: '关闭',
      onClick: () => {
        hideBubble();
        setAnim('idle');
      }
    });
  }

  const title = needsRetypeset.length > 0
    ? '检测到新的输出设置'
    : outputsDeletedList.length > 0
    ? '译文已被删除（可免重翻恢复）'
    : (canReExport.length > 0 ? '检测到新输出格式' : '这篇我翻过了');

  renderBubble({
    title,
    texts: lines,
    actions
  });
}
