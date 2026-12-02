'use strict';

const { isReferencesHeading, endsReferences } = require('./paper-sections');
const { isTableStart, isTableRow } = require('./markdown-table');
const { openingFence, closesFence } = require('./code-fence');

const {
  AlignmentType,
  BuilderElement,
  Document,
  HeadingLevel,
  ImageRun,
  Math: DocxMath,
  MathRun,
  MathFraction,
  MathRadical,
  MathSuperScript,
  MathSubScript,
  MathSubSuperScript,
  MathRoundBrackets,
  MathSquareBrackets,
  MathCurlyBrackets,
  MathAngledBrackets,
  Packer,
  PageOrientation,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} = require('docx');
const { imageSize } = require('image-size');

const { dataUriToBuffer } = require('./assets');
const { isCaptionText, splitInlineListItems, decodeHtmlEntities, figureGroupColumns, isNumericTableCell, splitMarkdownTableRow, splitLongTextMath, inferHtmlTableHeaderRows, tableNeedsLandscape, renderMath, getKatexCss } = require('./markdown');
const { CancelledError, isCancelled } = require('./errors');

const UNSUPPORTED_DATA_URI_RE = /(data:image\/(?:webp|svg\+xml);base64,[A-Za-z0-9+/=]+)/gi;
const IMAGE_CONVERSION_TIMEOUT_MS = 10000;
const LANDSCAPE_IMAGE_WIDTH = 984;

function sanitizeXmlText(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function imageType(mime) {
  const type = String(mime || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/pjpeg' || type === 'image/jfif') return 'jpg';
  if (type === 'image/gif') return 'gif';
  if (type === 'image/bmp') return 'bmp';
  if (type === 'image/png' || type === 'image/x-png') return 'png';
  return null;
}

function convertWithNativeImage(data, mime) {
  try {
    const { nativeImage } = require('electron');
    const image = nativeImage.createFromBuffer(data);
    if (!image || image.isEmpty()) return null;
    const png = image.toPNG();
    return png && png.length ? { data: png, mime: 'image/png' } : null;
  } catch {
    return null;
  }
}

function conversionCancelled(signal) {
  return !!(signal && signal.cancelled);
}

function conversionError(message) {
  return new Error(`DOCX 图片转换失败：${message}`);
}

function withConversionTimeout(operation, timeoutMs, label, signal, onAbort) {
  if (conversionCancelled(signal)) return Promise.reject(new CancelledError());
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let poll;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      fn(value);
    };
    const abort = (err) => {
      try {
        if (typeof onAbort === 'function') onAbort();
      } catch {

      }
      finish(reject, err);
    };
    timer = setTimeout(() => abort(conversionError(`${label}超时（${timeoutMs} 毫秒）`)), timeoutMs);
    poll = setInterval(() => {
      if (conversionCancelled(signal)) abort(new CancelledError());
    }, 100);
    Promise.resolve()
      .then(operation)
      .then((value) => finish(resolve, value), (err) => finish(reject, err));
  });
}

async function convertWithBrowserWindow(dataUri, mime, signal) {
  let BrowserWindow;
  try {
    ({ BrowserWindow } = require('electron'));
  } catch (err) {
    throw conversionError(`${mime} 需要 Electron 图片解码能力：${err.message}`);
  }
  if (!BrowserWindow) throw conversionError(`${mime} 需要 Electron 图片解码能力`);

  const win = new BrowserWindow({
    show: false,
    width: 2,
    height: 2,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      offscreen: true
    }
  });
  const destroy = () => {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {

    }
  };
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; font-src data:"></head><body><img id="source" src="${dataUri}"><script>window.__pptorReady = false; window.__pptorError = ''; const image = document.getElementById('source'); const markReady = () => { window.__pptorReady = true; }; image.addEventListener('load', markReady, { once: true }); image.addEventListener('error', () => { window.__pptorError = '图片解码失败'; }, { once: true }); if (image.complete && image.naturalWidth) markReady();</script></body></html>`;
  const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  try {
    await withConversionTimeout(
      () => win.loadURL(url),
      5000,
      '图片页面加载',
      signal,
      destroy
    );
    const pngUri = await withConversionTimeout(
      () =>
        win.webContents.executeJavaScript(
          `new Promise(async (resolve, reject) => {
            const image = document.getElementById('source');
            try {
              if (!image.complete) await new Promise((ok, bad) => { image.onload = ok; image.onerror = () => bad(new Error('图片解码失败')); });
              if (!image.naturalWidth || !image.naturalHeight) throw new Error(window.__pptorError || '图片解码失败');
              const canvas = document.createElement('canvas');
              canvas.width = image.naturalWidth;
              canvas.height = image.naturalHeight;
              canvas.getContext('2d').drawImage(image, 0, 0);
              resolve(canvas.toDataURL('image/png'));
            } catch (error) { reject(error); }
          })`,
          false
        ),
      5000,
      '图片 Canvas 转换',
      signal,
      destroy
    );
    if (typeof pngUri !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/i.test(pngUri)) {
      throw conversionError(`${mime} Canvas 未返回有效 PNG`);
    }
    const parsed = dataUriToBuffer(pngUri);
    if (!parsed || !parsed.data.length) throw conversionError(`${mime} Canvas 返回空 PNG`);
    return parsed;
  } catch (err) {
    if (err && (isCancelled(err) || /DOCX 图片转换失败/.test(err.message))) throw err;
    throw conversionError(`${mime} 无法通过隔离窗口转换：${err.message}`);
  } finally {
    destroy();
  }
}

async function convertUnsupportedImage(data, mime, signal) {
  const type = String(mime || '').toLowerCase();
  if (type !== 'image/webp' && type !== 'image/svg+xml') {
    throw new Error(`DOCX 不支持的图片格式：${mime || '未知'}`);
  }
  const native = convertWithNativeImage(data, type);
  if (native) return native;
  const uri = `data:${type};base64,${Buffer.from(data).toString('base64')}`;
  return convertWithBrowserWindow(uri, type, signal);
}

function prepareImage(parsed) {
  if (!parsed || !parsed.data || !parsed.data.length) throw new Error('DOCX 图片数据为空');
  if (parsed.data.length > 32 * 1024 * 1024) throw new Error('DOCX 图片超过 32 MB');

  const buf = parsed.data;
  if (buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
      parsed.mime = 'image/png';
      return parsed;
    }
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
      parsed.mime = 'image/jpeg';
      return parsed;
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      parsed.mime = 'image/gif';
      return parsed;
    }
    if (buf[0] === 0x42 && buf[1] === 0x4D) {
      parsed.mime = 'image/bmp';
      return parsed;
    }
  }
  throw new Error(`DOCX 图片尚未转换：${parsed.mime || '未知'}（请通过 markdownToDocx 导出）`);
}

function clampImageSize(data, mime, maxWidthLimit, maxHeightLimit) {

  let width = 600;
  let height = 360;
  try {
    const size = imageSize(data);
    if (size.width * size.height > 64000000) throw new RangeError('DOCX 图片像素超过安全上限');
    if (Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0) {
      const maxWidth = Number.isFinite(maxWidthLimit) && maxWidthLimit > 0 ? maxWidthLimit : 560;
      const maxHeight = Number.isFinite(maxHeightLimit) && maxHeightLimit > 0 ? maxHeightLimit : 760;
      const scale = Math.min(1, maxWidth / size.width, maxHeight / size.height);
      width = Math.max(1, Math.round(size.width * scale));
      height = Math.max(1, Math.round(size.height * scale));
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
  }
  return { width, height };
}

const DEFAULT_FONT = {
  ascii: 'Times New Roman',
  eastAsia: 'SimSun',
  hAnsi: 'Times New Roman',
  cs: 'Times New Roman'
};

const CELL_BORDERS = {
  top: { style: 'single', size: 4, color: '000000' },
  bottom: { style: 'single', size: 4, color: '000000' },
  left: { style: 'single', size: 4, color: '000000' },
  right: { style: 'single', size: 4, color: '000000' }
};

const SYMBOL_MAP = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', vartheta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
  nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ',
  upsilon: 'υ', phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', pm: '±', mp: '∓', div: '÷',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠',
  approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', propto: '∝',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇',
  cap: '∩', cup: '∪', setminus: '∖',
  forall: '∀', exists: '∃', nexists: '∄', emptyset: '∅', varnothing: '∅',
  nabla: '∇', partial: '∂', infty: '∞',
  to: '→', rightarrow: '→', leftarrow: '←', Leftarrow: '⇐', Rightarrow: '⇒',
  leftrightarrow: '↔', Leftrightarrow: '⇔', mapsto: '↦',
  cdots: '…', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
  angle: '∠', perp: '⊥', parallel: '∥',
  prime: '′', dag: '†', ddag: '‡',
  mid: '|', vert: '|', Vert: '‖', langle: '⟨', rangle: '⟩',
  circ: '°', texteuro: '€', leqslant: '≤', geqslant: '≥', nleq: '≰', ngeq: '≱',
  lesssim: '≲', gtrsim: '≳', ll: '≪', gg: '≫', asymp: '≈'
};

const FUNCTION_NAMES = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'coth',
  'exp', 'log', 'ln', 'lg',
  'lim', 'max', 'min', 'sup', 'inf', 'argmax', 'argmin',
  'det', 'dim', 'ker', 'hom', 'deg', 'gcd', 'Pr'
]);

const TEXT_COMMANDS = new Set([
  'text', 'textup', 'texttt', 'mathtt', 'mathrm', 'mathbf', 'mathit', 'textbf', 'bm',
  'operatorname', 'boldsymbol', 'mathbb', 'mathcal', 'mathsf',
  'rm', 'bf', 'it', 'sf', 'tt'
]);

function extractBraced(str, startIdx) {
  if (startIdx >= str.length || str[startIdx] !== '{') return null;
  let depth = 0;
  for (let i = startIdx; i < str.length; i++) {
    if (str[i] === '{' && (i === 0 || str[i - 1] !== '\\')) depth++;
    else if (str[i] === '}' && (i === 0 || str[i - 1] !== '\\')) {
      depth--;
      if (depth === 0) {
        return { content: str.slice(startIdx + 1, i), nextIdx: i + 1 };
      }
    }
  }
  return { content: str.slice(startIdx + 1), nextIdx: str.length };
}

function extractScriptArgument(str, startIdx) {
  let idx = startIdx;
  while (idx < str.length && /\s/.test(str[idx])) idx++;
  if (idx >= str.length) return null;
  if (str[idx] === '{') {
    const b = extractBraced(str, idx);
    return b ? { content: b.content, nextIdx: b.nextIdx } : null;
  }
  if (str[idx] === '\\') {

    const textCmdMatch = str.slice(idx).match(/^\\(mathrm|mathbf|mathit|textbf|bm|operatorname|boldsymbol|mathbb|mathcal|mathsf|rm|bf|it|sf|tt)\b/i);
    if (textCmdMatch) {
      let afterCmd = idx + textCmdMatch[0].length;
      while (afterCmd < str.length && /\s/.test(str[afterCmd])) afterCmd++;
      if (afterCmd < str.length && str[afterCmd] === '{') {
        const b = extractBraced(str, afterCmd);
        if (b) return { content: b.content, nextIdx: b.nextIdx };
      }
      const singleCharMatch = str.slice(afterCmd).match(/^([a-zA-Z0-9])/);
      if (singleCharMatch) {
        return { content: singleCharMatch[1], nextIdx: afterCmd + 1 };
      }
      const subCmdMatch = str.slice(afterCmd).match(/^(\\[a-zA-Z]+)/);
      if (subCmdMatch) {
        return { content: subCmdMatch[1], nextIdx: afterCmd + subCmdMatch[0].length };
      }
    }
    const m = str.slice(idx).match(/^\\[a-zA-Z]+/);
    if (m) {
      return { content: m[0], nextIdx: idx + m[0].length };
    }
  }
  return { content: str[idx], nextIdx: idx + 1 };
}

function rememberText(run, text) {
  Object.defineProperty(run, 'text', {
    value: String(text),
    writable: true,
    enumerable: false,
    configurable: true
  });
  return run;
}

function mathRun(text) {
  return rememberText(new MathRun(text), text);
}

function parseMathNodes(latex) {
  if (!latex) return [];
  const nodes = [];
  let i = 0;

  const s = String(latex).trim()
    .replace(/\s*\^\s*/g, '^')
    .replace(/\s*_\s*/g, '_')
    .replace(/\{\s*(-?\d+(?:\.\d+)?)\s*\}/g, '{$1}');

  function appendRun(text) {
    if (!text) return;
    if (nodes.length > 0 && nodes[nodes.length - 1] instanceof MathRun) {
      nodes[nodes.length - 1] = mathRun(String(nodes[nodes.length - 1].text || '') + text);
    } else {
      nodes.push(mathRun(text));
    }
  }

  while (i < s.length) {
    if (/\s/.test(s[i])) {
      appendRun(' ');
      i++;
      continue;
    }

    if (s[i] === '\\') {
      const rest = s.slice(i);

      if (/^\\[,;! ]/.test(rest)) {
        appendRun(' ');
        i += 2;
        continue;
      }

      if (/^\\[%&#$_{}]/.test(rest)) {
        appendRun(s[i + 1]);
        i += 2;
        continue;
      }

      const accent = rest.match(/^\\(bar|hat|tilde|dot|ddot|vec|acute|grave|overline|underline)\b/);
      if (accent) {
        const marks = { bar: '\u0304', hat: '\u0302', tilde: '\u0303', dot: '\u0307', ddot: '\u0308', vec: '\u20d7', acute: '\u0301', grave: '\u0300', overline: '\u0305', underline: '\u0332' };
        let cur = i + accent[0].length;
        while (cur < s.length && /\s/.test(s[cur])) cur++;
        let target = null;
        if (s[cur] === '{') {
          const brace = extractBraced(s, cur);
          if (brace) target = { content: brace.content, nextIdx: brace.nextIdx };
        } else if (cur < s.length && !/\s/.test(s[cur])) {
          target = { content: s[cur], nextIdx: cur + 1 };
        }
        if (target) {
          const plain = target.content.replace(/[\\{}]/g, '').trim();
          appendRun((plain || '') + (marks[accent[1]] || ''));
          i = target.nextIdx;
          continue;
        }
      }
      if (/^\\quad\b/.test(rest)) {
        appendRun('   ');
        i += 5;
        continue;
      }
      if (/^\\qquad\b/.test(rest)) {
        appendRun('      ');
        i += 6;
        continue;
      }

      if (/^\\frac\b/.test(rest)) {
        let cur = i + 5;
        while (cur < s.length && /\s/.test(s[cur])) cur++;
        const num = extractBraced(s, cur);
        if (num) {
          cur = num.nextIdx;
          while (cur < s.length && /\s/.test(s[cur])) cur++;
          const den = extractBraced(s, cur);
          if (den) {
            const numNodes = parseMathNodes(num.content);
            const denNodes = parseMathNodes(den.content);
            nodes.push(
              new MathFraction({
                numerator: numNodes.length ? numNodes : [mathRun('')],
                denominator: denNodes.length ? denNodes : [mathRun('')]
              })
            );
            i = den.nextIdx;
            continue;
          }
        }
      }

      if (/^\\sqrt\b/.test(rest)) {
        let cur = i + 5;
        while (cur < s.length && /\s/.test(s[cur])) cur++;
        let degree = null;
        if (s[cur] === '[') {
          const closeBracket = s.indexOf(']', cur);
          if (closeBracket > cur) {
            degree = s.slice(cur + 1, closeBracket);
            cur = closeBracket + 1;
            while (cur < s.length && /\s/.test(s[cur])) cur++;
          }
        }
        const inner = extractBraced(s, cur);
        if (inner) {
          const innerNodes = parseMathNodes(inner.content);
          const children = innerNodes.length ? innerNodes : [mathRun('')];
          if (degree && String(degree).trim()) {

            appendRun(`[${String(degree).trim()}]`);
          }
          nodes.push(
            new MathRadical({
              children
            })
          );
          i = inner.nextIdx;
          continue;
        }
      }

      const textCmdMatch = rest.match(/^\\[a-zA-Z]+\s*\{/);
      if (textCmdMatch) {
        const cmd = textCmdMatch[0].slice(1).replace(/\s*\{$/, '');
        if (TEXT_COMMANDS.has(cmd)) {
          const braceStart = i + textCmdMatch[0].length - 1;
          const braced = extractBraced(s, braceStart);
          if (braced) {
            let content = braced.content;
            if (cmd === 'text' || cmd === 'textbf') {
              appendRun(content.replace(/\\\^\s*\{\s*([A-Za-z])\s*\}/g, '$1\u0302'));
          } else if (cmd === 'mathsf') {
            content = content.trim();
            nodes.push(...(content.includes('\\') ? parseMathNodes(content) : [mathRun(content)]));
            } else {

            content = content.replace(/([a-zA-Z0-9])\s+(?=[a-zA-Z0-9])/g, '$1');
              content = content.trim();
              if (content.includes('\\')) {
                nodes.push(...parseMathNodes(content));
              } else {
                appendRun(content);
              }
            }
            i = braced.nextIdx;
            continue;
          }
        }
      }

      const unbracedCmdMatch = rest.match(/^\\(textup|mathtt|mathrm|mathbf|mathit|textbf|bm|operatorname|boldsymbol|mathbb|mathcal|mathsf|rm|bf|it|sf|tt)\b/i);
      if (unbracedCmdMatch) {
        let afterCmd = i + unbracedCmdMatch[0].length;
        while (afterCmd < s.length && /\s/.test(s[afterCmd])) afterCmd++;
        if (afterCmd < s.length) {
          if (s[afterCmd] === '{') {

          } else {
            const nextChar = s[afterCmd];
            if (/[a-zA-Z0-9]/.test(nextChar)) {
              if (unbracedCmdMatch[1].toLowerCase() === 'mathsf') nodes.push(mathRun(nextChar));
              else appendRun(nextChar);
              i = afterCmd + 1;
              continue;
            } else if (nextChar === '\\') {

              i = afterCmd;
              continue;
            }
          }
        }
      }

      const leftMatch = rest.match(/^\\left\b\s*(\(|\[|\\\{|\\\}|\||\\\||\\langle|\.)/);
      if (leftMatch) {
        const leftDelim = leftMatch[1];
        let depth = 1;
        let pos = i + leftMatch[0].length;
        let rightMatch = null;

        while (pos < s.length) {
          const sub = s.slice(pos);
          const subLeft = sub.match(/^\\left\b\s*(\(|\[|\\\{|\\\}|\||\\\||\\langle|\.)/);
          if (subLeft) {
            depth++;
            pos += subLeft[0].length;
            continue;
          }
          const subRight = sub.match(/^\\right\b\s*(\)|\]|\\\}|\\\{|\||\\\||\\rangle|\.)/);
          if (subRight) {
            depth--;
            if (depth === 0) {
              rightMatch = {
                start: pos,
                end: pos + subRight[0].length,
                delim: subRight[1]
              };
              break;
            }
            pos += subRight[0].length;
            continue;
          }
          pos++;
        }

        if (rightMatch) {
          const innerContent = s.slice(i + leftMatch[0].length, rightMatch.start);
          const innerNodes = parseMathNodes(innerContent);
          const rightDelim = rightMatch.delim;

          if (leftDelim === '(' && rightDelim === ')') {
            nodes.push(new MathRoundBrackets({ children: innerNodes }));
          } else if (leftDelim === '[' && rightDelim === ']') {
            nodes.push(new MathSquareBrackets({ children: innerNodes }));
          } else if ((leftDelim === '\\{' || leftDelim === '{') && (rightDelim === '\\}' || rightDelim === '}')) {
            nodes.push(new MathCurlyBrackets({ children: innerNodes }));
          } else if (leftDelim === '\\langle' && rightDelim === '\\rangle') {
            nodes.push(new MathAngledBrackets({ children: innerNodes }));
          } else {
            if (leftDelim !== '.') {
              const lChar = leftDelim === '\\{' ? '{' : leftDelim === '\\}' ? '}' : leftDelim === '\\|' ? '‖' : leftDelim === '\\langle' ? '⟨' : leftDelim;
              appendRun(lChar);
            }
            nodes.push(...innerNodes);
            if (rightDelim !== '.') {
              const rChar = rightDelim === '\\}' ? '}' : rightDelim === '\\{' ? '{' : rightDelim === '\\|' ? '‖' : rightDelim === '\\rangle' ? '⟩' : rightDelim;
              appendRun(rChar);
            }
          }
          i = rightMatch.end;
          continue;
        } else {

          if (leftDelim !== '.') {
            appendRun(leftDelim === '\\{' ? '{' : leftDelim === '\\}' ? '}' : leftDelim);
          }
          i += leftMatch[0].length;
          continue;
        }
      }

      const rightOrphanMatch = rest.match(/^\\right\b\s*(\)|\]|\\\}|\\\{|\||\\\||\\rangle|\.)/);
      if (rightOrphanMatch) {
        const rDelim = rightOrphanMatch[1];
        if (rDelim !== '.') {
          appendRun(rDelim === '\\}' ? '}' : rDelim === '\\{' ? '{' : rDelim);
        }
        i += rightOrphanMatch[0].length;
        continue;
      }

      const bigMatch = rest.match(/^\\(?:big|Big|bigg|Bigg)[lr]?\s*([(\[\])/|]|\\[{}|])/i);
      if (bigMatch) {
        const bDelim = bigMatch[1];
        appendRun(bDelim === '\\{' ? '{' : bDelim === '\\}' ? '}' : bDelim === '\\|' ? '‖' : bDelim);
        i += bigMatch[0].length;
        continue;
      }

      if (/^\\[{}]/.test(rest)) {
        appendRun(rest[1]);
        i += 2;
        continue;
      }

      const cmdMatch = rest.match(/^\\[a-zA-Z]+/);
      if (cmdMatch) {
        const cmd = cmdMatch[0].slice(1);
        if (SYMBOL_MAP[cmd]) {
          appendRun(SYMBOL_MAP[cmd]);
          i += cmdMatch[0].length;
          while (i < s.length && /\s/.test(s[i])) i++;
          continue;
        }
        if (FUNCTION_NAMES.has(cmd)) {
          appendRun(cmd + ' ');
          i += cmdMatch[0].length;
          continue;
        }
        appendRun(`\\${cmd}`);
        i += cmdMatch[0].length;
        continue;
      }

      appendRun(s[i]);
      i++;
      continue;
    }

    if (s[i] === '^' || s[i] === '_') {
      const firstIsSuper = s[i] === '^';
      const firstArg = extractScriptArgument(s, i + 1);
      if (firstArg) {
        let nextIdx = firstArg.nextIdx;
        let secondArg = null;

        let checkIdx = nextIdx;
        while (checkIdx < s.length && /\s/.test(s[checkIdx])) checkIdx++;
        if (checkIdx < s.length && (s[checkIdx] === (firstIsSuper ? '_' : '^'))) {
          secondArg = extractScriptArgument(s, checkIdx + 1);
          if (secondArg) {
            nextIdx = secondArg.nextIdx;
          }
        }

        const supContent = firstIsSuper ? firstArg.content : (secondArg ? secondArg.content : null);
        const subContent = !firstIsSuper ? firstArg.content : (secondArg ? secondArg.content : null);

        let base = nodes.length ? nodes.pop() : mathRun('');

        if (supContent !== null && subContent !== null) {
          nodes.push(
            new MathSubSuperScript({
              children: [base],
              subScript: parseMathNodes(subContent),
              superScript: parseMathNodes(supContent)
            })
          );
        } else if (supContent !== null) {
          nodes.push(
            new MathSuperScript({
              children: [base],
              superScript: parseMathNodes(supContent)
            })
          );
        } else if (subContent !== null) {
          nodes.push(
            new MathSubScript({
              children: [base],
              subScript: parseMathNodes(subContent)
            })
          );
        }
        i = nextIdx;
        continue;
      }
    }

    if (s[i] === '{') {
      const b = extractBraced(s, i);
      if (b) {
        const innerNodes = parseMathNodes(b.content);
        nodes.push(...innerNodes);
        i = b.nextIdx;
        continue;
      }
    }

    appendRun(s[i]);
    i++;
  }

  return nodes;
}

function latexToDocxMath(latex) {
  let clean = String(latex || '').trim();
  if (clean.startsWith('$$') && clean.endsWith('$$') && clean.length >= 4) {
    clean = clean.slice(2, -2).trim();
  } else if (clean.startsWith('$') && clean.endsWith('$') && clean.length >= 2) {
    clean = clean.slice(1, -1).trim();
  }

  clean = clean
    .replace(/^\\begin\{(?:equation|align|gather|multline|cases|matrix|aligned|bmatrix|pmatrix|vmatrix)\*?\}/, '')
    .replace(/\\end\{(?:equation|align|gather|multline|cases|matrix|aligned|bmatrix|pmatrix|vmatrix)\*?\}$/, '')
    .replace(/\\begin\{[^}]+\}/g, '')
    .replace(/\\end\{[^}]+\}/g, '')
    .replace(/\\\\/g, ' ; ')
    .replace(/&/g, ' ')
    .trim();

  let eqTag = null;
  clean = clean
    .replace(/\\tag\*?\s*\{([^}]+)\}/g, (_m, t) => {
      eqTag = t.trim();
      return '';
    })
    .replace(/\\tag\*?\s*(\d+)/g, (_m, t) => {
      eqTag = t.trim();
      return '';
    })
    .trim();

  if (eqTag) {
    const formattedTag = eqTag.startsWith('(') && eqTag.endsWith(')') ? eqTag : `(${eqTag})`;
    clean = `${clean} \\qquad ${formattedTag}`;
  }

  clean = clean.replace(/(\d)\s+(?=\d)/g, '$1');
  clean = clean.replace(/(\d)\s*\.\s*(\d)/g, '$1.$2');

  try {
    const nodes = parseMathNodes(clean);
    return new DocxMath({
      children: nodes.length ? nodes : [mathRun(clean)]
    });
  } catch {
    return new DocxMath({
      children: [mathRun(clean)]
    });
  }
}

function plainText(value) {
  return sanitizeXmlText(
    String(value || '')
      .replace(/\\([\\`*_{}\[\]()#+.!<>-])/g, '$1')
      .replace(/<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>/gi, '$2')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\^([^^]+)\^/g, '$1')
  );
}

function textRun(value, options = {}) {
  const runOptions = {
    text: plainText(value),
    font: DEFAULT_FONT,
    color: '000000',
    ...options
  };
  if (options.font && typeof options.font === 'string') {
    runOptions.font = options.font;
  } else if (options.font && typeof options.font === 'object') {
    runOptions.font = { ...DEFAULT_FONT, ...options.font };
  }
  return rememberText(new TextRun(runOptions), runOptions.text);
}

const inlineBufferCache = new Map();
const mathImageRuns = new WeakSet();
const wideMathImageRuns = new WeakSet();
const wideMathParagraphs = new WeakSet();
function markWideMathParagraph(paragraph, runs) {
  if ((runs || []).some(run => wideMathImageRuns.has(run))) wideMathParagraphs.add(paragraph);
  return paragraph;
}
function decodeDataUriCached(uri) {
  let hit = inlineBufferCache.get(uri);
  if (!hit) {
    hit = dataUriToBuffer(uri);
    if (hit) {
      inlineBufferCache.set(uri, hit);
      if (inlineBufferCache.size > 300) {
        const firstKey = inlineBufferCache.keys().next().value;
        inlineBufferCache.delete(firstKey);
      }
    }
  }
  return hit;
}

function parseInlineRuns(text, defaultOptions = {}) {
  const source = String(text || '');
  const runs = [];
  let cursor = 0;

  const tokenRe = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)|!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)|(<img\b[^>]*>)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(\uE100PPTOR_MATH_SOURCE_([A-Za-z0-9+/=]+)\uE101)/gi;
  let match;

  while ((match = tokenRe.exec(source))) {
    if (match.index > cursor) runs.push(...formatTextRuns(source.slice(cursor, match.index), defaultOptions));
    if (match[1]) {
      const token = match[1];
      const formula = token.startsWith('$$') ? token.slice(2, -2) : token.slice(1, -1);
      const splitMath = defaultOptions.tableCellMath ? splitLongTextMath(formula) : null;
      if (splitMath) {
        for (const part of splitMath) {
          if (part.type === 'math') runs.push(latexToDocxMath(part.latex));
          else runs.push(...formatTextRuns(part.text, defaultOptions));
        }
      } else {
        runs.push(latexToDocxMath(token));
      }
    } else if (match[3]) {
      const src = match[3];
      if (/^https?:/i.test(src)) {
        runs.push(...formatTextRuns(`[外部图片：${match[2] || '图'}](${src})`, defaultOptions));
      } else if (/^data:/i.test(src)) {
        const parsed = decodeDataUriCached(src);
        if (!parsed) {
          runs.push(...formatTextRuns(`[图片数据无效：${match[2] || '未命名图片'}]`, defaultOptions));
        } else {
          const image = prepareImage(parsed);
          runs.push(new ImageRun({ type: imageType(image.mime), data: image.data, transformation: clampImageSize(image.data, image.mime, defaultOptions.imageMaxWidth, defaultOptions.imageMaxHeight) }));
        }
      } else {
        runs.push(...formatTextRuns(`[缺图占位：${match[2] || src}]`, defaultOptions));
      }
    } else if (match[4]) {
      const tag = match[4];
      const srcMatch = tag.match(/\bsrc\s*=\s*(["'])([^"']+)\1/i);
      const src = srcMatch && srcMatch[2];
      if (!src) {
        runs.push(...formatTextRuns('[图片]', defaultOptions));
      } else if (/^https?:/i.test(src)) {
        runs.push(...formatTextRuns(`[外部图片](${src})`, defaultOptions));
      } else if (/^data:/i.test(src)) {
        const parsed = decodeDataUriCached(src);
        if (!parsed) {
          runs.push(...formatTextRuns('[图片数据无效]', defaultOptions));
        } else {
          const image = prepareImage(parsed);
          let transformation = clampImageSize(image.data, image.mime, defaultOptions.imageMaxWidth, defaultOptions.imageMaxHeight);
          if (/class="[^"]*\bmath-fallback\b/.test(tag)) {
            const width = Number(tag.match(/\bwidth="([\d.]+)"/)?.[1]);
            const height = Number(tag.match(/\bheight="([\d.]+)"/)?.[1]);
            if (width && height) {
              const isWideMath = /class="[^"]*math-fallback-wide/.test(tag);
              const maxWidth = isWideMath ? LANDSCAPE_IMAGE_WIDTH : (defaultOptions.imageMaxWidth || 602);
              const scale = Math.min(1, maxWidth / width);
              transformation = { width: width * scale, height: height * scale };
            }
          }
          const run = new ImageRun({ type: imageType(image.mime), data: image.data, transformation });
          if (/class="[^"]*\bmath-fallback\b/.test(tag)) {
            mathImageRuns.add(run);
            if (/class="[^"]*math-fallback-wide/.test(tag)) wideMathImageRuns.add(run);
          }
          runs.push(run);
        }
      } else {
        runs.push(...formatTextRuns('[缺图占位]', defaultOptions));
      }
    } else if (match[5]) {
      runs.push(...formatTextRuns(match[5], defaultOptions));
    } else if (match[7]) {
      const sourceMath = Buffer.from(match[8], 'base64').toString('utf8');
      runs.push(rememberText(new TextRun({ text: sourceMath, font: 'Consolas', size: 18, color: '000000' }), sourceMath));
    } else {
      runs.push(...formatTextRuns(match[0], defaultOptions));
    }
    cursor = tokenRe.lastIndex;
  }
  if (cursor < source.length) runs.push(...formatTextRuns(source.slice(cursor), defaultOptions));
  return runs.length ? runs : [textRun('', defaultOptions)];
}

async function prepareMarkdownImages(markdown, { signal, conversionCache = new Map() } = {}) {
  const source = String(markdown || '');
  const uris = [...source.matchAll(UNSUPPORTED_DATA_URI_RE)].map((match) => match[1]);
  for (const uri of new Set(uris)) {
    if (conversionCancelled(signal)) throw new CancelledError();
    if (!conversionCache.has(uri)) {
      const parsed = dataUriToBuffer(uri);
      if (!parsed) throw conversionError('内嵌 WebP/SVG 数据无效');
      conversionCache.set(uri, convertUnsupportedImage(parsed.data, parsed.mime, signal));
    }
    const converted = await conversionCache.get(uri);
    if (!converted || !converted.data || !converted.data.length) {
      throw conversionError('内嵌 WebP/SVG 转换结果为空');
    }
    conversionCache.set(uri, `data:image/png;base64,${converted.data.toString('base64')}`);
  }
  return source.replace(UNSUPPORTED_DATA_URI_RE, (_full, uri) => {
    const converted = conversionCache.get(uri);
    if (typeof converted !== 'string') throw conversionError('图片转换缓存损坏');
    return converted;
  });
}

function formatTextRuns(value, defaultOptions = {}) {
  const text = String(value || '');
  if (!text) return [];
  const runs = [];
  const re = /(<sup\b[^>]*>[\s\S]*?<\/sup>|<sub\b[^>]*>[\s\S]*?<\/sub>|\^[^^]+\^|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_)/gi;
  let cursor = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > cursor) runs.push(textRun(text.slice(cursor, match.index), defaultOptions));
    const token = match[0];
    const lower = token.toLowerCase();
    if (lower.startsWith('<sup')) {
      const inner = token.replace(/<\/?sup\b[^>]*>/gi, '');
      runs.push(textRun(inner, { ...defaultOptions, superScript: true }));
    } else if (lower.startsWith('<sub')) {
      const inner = token.replace(/<\/?sub\b[^>]*>/gi, '');
      runs.push(textRun(inner, { ...defaultOptions, subScript: true }));
    } else if (token.startsWith('^') && token.endsWith('^')) {
      runs.push(textRun(token.slice(1, -1), { ...defaultOptions, superScript: true }));
    } else if (token.startsWith('**') || token.startsWith('__')) {
      runs.push(textRun(token.slice(2, -2), { ...defaultOptions, bold: true }));
    } else if (token.startsWith('~~')) {
      runs.push(textRun(token.slice(2, -2), { ...defaultOptions, strike: true }));
    } else if ((token.startsWith('*') && token.endsWith('*')) || (token.startsWith('_') && token.endsWith('_'))) {
      runs.push(textRun(token.slice(1, -1), { ...defaultOptions, italics: true }));
    } else {
      runs.push(textRun(token.slice(1, -1), { ...defaultOptions, font: 'Consolas' }));
    }
    cursor = re.lastIndex;
  }
  if (cursor < text.length) runs.push(textRun(text.slice(cursor), defaultOptions));
  return runs;
}

function tableCell(text, { bold = false, rowSpan, columnSpan, compact = false, ultraCompact = false } = {}) {
  const numeric = isNumericTableCell(text);
  const cell = new TableCell({
    borders: CELL_BORDERS,
    margins: ultraCompact ? { top: 20, bottom: 20, left: 20, right: 20 } : numeric && compact ? { top: 40, bottom: 40, left: 40, right: 40 } : undefined,
    children: [
      new Paragraph({
        children: parseInlineRuns(text, { ...(bold ? { bold: true } : {}), ...(ultraCompact ? { size: 16 } : numeric && compact ? { size: 16 } : {}), tableCellMath: true })
      })
    ],
    rowSpan,
    columnSpan
  });
  if (numeric) {

    cell.root[0].root.push(new BuilderElement({ name: 'w:noWrap' }));
  }
  return cell;
}

function tableColumnWidths(columnCount, needsLandscape) {
  const count = Math.max(1, Number(columnCount) || 1);
  const total = needsLandscape ? 14838 : 9906;
  if (count === 2) {
    const first = Math.round(total * 0.24);
    return [first, total - first];
  }
  const standard = Math.floor(total / count);
  return Array.from({ length: count }, (_value, index) => index === count - 1
    ? total - standard * (count - 1)
    : standard);
}

function tableFromRows(rows) {
  const validRows = (rows || []).filter((r) => Array.isArray(r) && r.some((c) => String(c || '').trim().length > 0));
  if (!validRows.length) return null;
  const width = validRows.reduce((n, row) => Math.max(n, row.length), 1);
  const compact = width > 8;
  const ultraCompact = width >= 14;
  const needsLandscape = tableNeedsLandscape(validRows);
  const table = new Table({
    alignment: AlignmentType.CENTER,
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: tableColumnWidths(width, needsLandscape),
    rows: validRows.map((row, rowIndex) =>
      new TableRow({

        cantSplit: rowIndex === 0 || (validRows.length <= 8 && row.every(cell => String(cell || '').length < 600)),
        tableHeader: rowIndex === 0,
        children: Array.from({ length: width }, (_, col) =>
          tableCell(row[col] || '', { bold: rowIndex === 0, compact, ultraCompact })
        )
      })
    )
  });
  return markWideTable(table, needsLandscape);
}

const wideTables = new WeakSet();
const tableCaptions = new WeakSet();
function markWideTable(table, needsLandscape) {
  if (needsLandscape) wideTables.add(table);
  return table;
}

function htmlCellToMarkdown(value) {
  let text = String(value || '')
    .replace(/<img\b[^>]*\bsrc\s*=\s*(["'])(data:[^"']+)\1[^>]*>/gi, (_m, _q, src) => `![图](${src})`)
    .replace(/<br\s*\/?>/gi, '；')
    .replace(/<\/(?:p|li|div|h[1-6]|tr)>/gi, '；')
    .replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text).replace(/；(\s*；)+/g, '；').replace(/^\s*[；;]\s*/, '').replace(/\s*[；;]\s*$/, '');
  text = splitInlineListItems(text, '；');
  return sanitizeXmlText(text.trim());
}

function tableFromHtml(html) {
  try {
    const rawRows = [];
    const source = String(html || '');
    const theadRanges = [...source.matchAll(/<thead\b[^>]*>[\s\S]*?<\/thead\s*>/gi)]
      .map((match) => [match.index, match.index + match[0].length]);
    const inferredHeaderRows = theadRanges.length ? 0 : inferHtmlTableHeaderRows(source);
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(source))) {
      const cells = [];
      const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) {
        const attrs = cellMatch[2] || '';
        const span = (name) => {
          const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i'));
          return m ? Math.max(1, Number(m[1])) : undefined;
        };
        cells.push({
          text: htmlCellToMarkdown(cellMatch[3]),
          rowSpan: span('rowspan'),
          columnSpan: span('colspan'),
          header: cellMatch[1].toLowerCase() === 'th'
        });
      }
      if (cells.length) {
        const inThead = theadRanges.some(([start, end]) => rowMatch.index >= start && rowMatch.index < end);
        rawRows.push({ cells, header: theadRanges.length ? inThead : rawRows.length < inferredHeaderRows });
      }
    }
    if (!rawRows.length) return null;

    const columnCount = Math.max(...rawRows.map(({ cells }) =>
      cells.reduce((count, cell) => count + (cell.columnSpan || 1), 0)
    ));
    const compact = columnCount > 8;
    const ultraCompact = columnCount >= 14;
    const needsLandscape = tableNeedsLandscape(source);

    const table = new Table({
      alignment: AlignmentType.CENTER,
      width: { size: 100, type: WidthType.PERCENTAGE },
      columnWidths: tableColumnWidths(columnCount, needsLandscape),
      rows: rawRows.map(({ cells: row, header }, rowIndex) => {
        const remainingRows = rawRows.length - rowIndex;
        return new TableRow({
          cantSplit: header || (rawRows.length <= 8 && row.every(cell => cell.text.length < 600)),
          tableHeader: header,
          children: row.map((cell) => {
            const rawSpan = cell.rowSpan && cell.rowSpan > 1 ? Math.min(cell.rowSpan, remainingRows) : undefined;
            const safeRowSpan = rawSpan && rawSpan > 1 ? rawSpan : undefined;
            return tableCell(cell.text, {
              bold: header || cell.header,
              rowSpan: safeRowSpan,
              columnSpan: cell.columnSpan,
              compact,
              ultraCompact
            });
          })
        });
      })
    });
    return markWideTable(table, needsLandscape);
  } catch (err) {
    console.warn('[docx] HTML 表格转换异常，已跳过：', err.message);
    return null;
  }
}

function nextBlockIsTable(lines, startIndex) {
  let index = startIndex;
  while (index < lines.length && !String(lines[index] || '').trim()) index++;
  const line = String(lines[index] || '').trim();
  if (/^<table\b/i.test(line)) return true;
  return isTableStart(line, lines[index + 1]);
}

function nextBlockIsTranslatedCaption(lines, index) {
  while (index < lines.length && !String(lines[index] || '').trim()) index++;
  if (String(lines[index] || '').trim() !== '> **[译]**') return false;
  const caption = [];
  for (index++; index < lines.length && lines[index].trim().startsWith('>'); index++) {
    caption.push(lines[index].trim().replace(/^>\s?/, ''));
  }
  return isCaptionText(caption.join('\n'));
}

function markdownChildren(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const children = [];
  const inRefsDocx = { value: false };
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t) {
      i++;
      continue;
    }

    if (/^<table\b/i.test(t)) {
      const table = [raw];
      i++;
      if (!/<\/table\s*>/i.test(raw)) {
        while (i < lines.length && !/<\/table\s*>/i.test(lines[i])) table.push(lines[i++]);
        if (i < lines.length) table.push(lines[i++]);
      }
      const parsed = tableFromHtml(table.join('\n'));
      if (parsed) children.push(parsed);
      continue;
    }

    if (/^(```|~~~)/.test(t)) {
      const marker = openingFence(t);
      const lang = t.slice(marker.length).trim();
      const code = [];
      i++;
      while (i < lines.length && !closesFence(lines[i].trim(), marker)) code.push(lines[i++]);
      if (i < lines.length) i++;
      if (lang) {
        const langText = sanitizeXmlText(lang);
        children.push(
          new Paragraph({
            children: [rememberText(new TextRun({ text: langText, font: 'Consolas', size: 16, color: '555555' }), langText)],
            spacing: { before: 80, after: 20 }
          })
        );
      }
      const codeText = sanitizeXmlText(code.join('\n'));
      children.push(
        new Paragraph({
          children: [rememberText(new TextRun({ text: codeText, font: 'Consolas', size: 19, color: '000000' }), codeText)],
          border: {
            top: { color: '000000', size: 4, style: 'single' },
            bottom: { color: '000000', size: 4, style: 'single' },
            left: { color: '000000', size: 4, style: 'single' },
            right: { color: '000000', size: 4, style: 'single' }
          },
          spacing: { before: lang ? 20 : 80, after: 80 }
        })
      );
      continue;
    }

if (t.startsWith('$$')) {
      if (t.length > 4 && t.endsWith('$$')) {
        children.push(
          new Paragraph({
            children: [latexToDocxMath(t.slice(2, -2))],
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 120 }
          })
        );
        i++;
        continue;
      }
      const tex = [t];
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        tex.push(lines[i++]);
      }
      if (i < lines.length) {
        tex.push(lines[i++]);
      }
      const formula = tex.join('\n').replace(/^\$\$/, '').replace(/\$\$$/, '');
      children.push(
        new Paragraph({
          children: [latexToDocxMath(formula)],
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 120 }
        })
      );
      continue;
    }

    const heading = t.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const inner = heading[2];
      const level = heading[1].length;
      if (isReferencesHeading(inner)) {
        inRefsDocx.value = true;
      } else if (endsReferences(t)) {
        inRefsDocx.value = false;
      }
      const strictCaption = /^\s*(?:图|表|表格|Figure|Fig\.|Table|Tab\.)\s*[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i.test(inner.trim());
      if (isCaptionText(inner) && strictCaption) {

        const map = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
        const capLevel = Math.min(6, Math.max(3, level));
        children.push(
          new Paragraph({
            heading: map[capLevel - 1],
            children: parseInlineRuns(inner, { bold: true }),
            alignment: AlignmentType.CENTER,
            keepNext: nextBlockIsTable(lines, i + 1) || nextBlockIsTranslatedCaption(lines, i + 1),
            spacing: { before: 120, after: 180 }
          })
        );
        if (nextBlockIsTable(lines, i + 1)) tableCaptions.add(children[children.length - 1]);
      } else {
        const map = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
        children.push(new Paragraph({ heading: map[level - 1], children: parseInlineRuns(inner, { bold: true }) }));
      }
      i++;
      continue;
    }

    if (isTableStart(t, lines[i + 1])) {
      const rows = [splitMarkdownTableRow(lines[i])];
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) rows.push(splitMarkdownTableRow(lines[i++]));
      const tbl = tableFromRows(rows);
      if (tbl) children.push(tbl);
      continue;
    }

    if (t.startsWith('>')) {
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quote.push(lines[i++].trim().replace(/^>\s?/, ''));
      }

      const innerChildren = markdownChildren(quote.join('\n'));
      for (const child of innerChildren) {
        if (child instanceof Paragraph) {
          child.indent = { ...(child.indent || {}), left: 360 };
          child.border = { ...(child.border || {}), left: { color: '000000', size: 12, style: 'single', space: 8 } };
        }
        children.push(child);
      }
      if (!innerChildren.length) {
        children.push(new Paragraph({
          children: parseInlineRuns(quote.join('\n')),
          indent: { left: 360 },
          border: { left: { color: '000000', size: 12, style: 'single', space: 8 } }
        }));
      }
      continue;
    }

    if (/^([-*+]|\d+\.)\s+/.test(t)) {
      const ordered = /^\d+\./.test(t);
      while (i < lines.length && /^([-*+]|\d+\.)\s+/.test(lines[i].trim())) {
        const item = lines[i++].trim().replace(/^([-*+]|\d+\.)\s+/, '');
        children.push(new Paragraph({ children: parseInlineRuns(item), bullet: ordered ? undefined : { level: 0 }, numbering: ordered ? { reference: 'pptor-numbering', level: 0 } : undefined }));
      }
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      children.push(new Paragraph({ border: { bottom: { color: '000000', size: 6, style: 'single', space: 1 } } }));
      i++;
      continue;
    }

    const paragraph = [raw];
    i++;
    while (i < lines.length && lines[i].trim() && !isTableStart(lines[i], lines[i + 1]) && !/^(#{1,6})\s|^(```|~~~)|^\||^>|^([-*+]|\d+\.)\s+|^\$\$/.test(lines[i].trim())) paragraph.push(lines[i++]);
    const rawPara = paragraph.join('\n');
    if (isReferencesHeading(rawPara)) {
      inRefsDocx.value = true;
    } else if (endsReferences(paragraph[0])) {
      inRefsDocx.value = false;
    }

    if (/\$\$[\s\S]+?\$\$/.test(rawPara) && rawPara.replace(/\$\$[\s\S]+?\$\$/g, '').trim().length > 0) {
      const parts = rawPara.split(/(\$\$[\s\S]+?\$\$)/g).map((s) => s.trim()).filter(Boolean);
      for (const part of parts) {
        if (/^\$\$[\s\S]+\$\$$/.test(part)) {
          children.push(new Paragraph({ children: [latexToDocxMath(part.slice(2, -2))], alignment: AlignmentType.CENTER, spacing: { before: 120, after: 120 } }));
        } else if (part) {
          const pr = parseInlineRuns(part, {});
          children.push(new Paragraph({ children: pr, indent: inRefsDocx.value ? { left: 360, hanging: 360 } : { firstLine: 440 }, spacing: { after: 120 } }));
        }
      }
      continue;
    }
    const isCaption = isCaptionText(rawPara);

    const imageCountInPara = (rawPara.match(/!\[[^\]]*\]\([^)]*\)/g) || []).length +
      (rawPara.match(/<img\b(?![^>]*class="math-fallback")/gi) || []).length;
    const groupCols = figureGroupColumns(imageCountInPara, rawPara);
    const groupOpts = imageCountInPara >= 2
      ? { imageMaxWidth: Math.floor((560 - (groupCols - 1) * 8) / groupCols), imageMaxHeight: Math.floor(650 / Math.ceil(imageCountInPara / groupCols)) }
      : {};
    const runs = parseInlineRuns(rawPara, isCaption ? { bold: true, ...groupOpts } : groupOpts);
    const nonWhitespaceRuns = runs.filter((r) => {
      if (r instanceof ImageRun || r instanceof DocxMath) return true;
      const text = r.text || '';
      return text.trim().length > 0;
    });
    const hasImage = runs.some((r) => r instanceof ImageRun && !mathImageRuns.has(r));
    const isFormulaOnly = nonWhitespaceRuns.length > 0 && nonWhitespaceRuns.every(r => r instanceof DocxMath || mathImageRuns.has(r));
    const isImageOnly = hasImage && nonWhitespaceRuns.every((r) => r instanceof ImageRun);
    const isMixedImageText = hasImage && !isImageOnly;

    if (isCaption) {
      children.push(
        new Paragraph({
          children: runs,
          alignment: AlignmentType.CENTER,
          keepNext: nextBlockIsTable(lines, i) || nextBlockIsTranslatedCaption(lines, i),
          keepLines: true,
          spacing: { before: 80, after: 180 }
        })
      );
      if (nextBlockIsTable(lines, i)) tableCaptions.add(children[children.length - 1]);
    } else if (isFormulaOnly) {
      children.push(markWideMathParagraph(new Paragraph({ children: runs, alignment: AlignmentType.CENTER, keepLines: true, spacing: { before: 120, after: 120 } }), runs));
    } else if (isImageOnly) {
      children.push(
        new Paragraph({
          children: runs,
          alignment: AlignmentType.CENTER,
          keepNext: true,
          keepLines: true,
          spacing: { before: 140, after: 60 }
        })
      );
    } else if (isMixedImageText) {

      const imageRuns = runs.filter((r) => r instanceof ImageRun && !mathImageRuns.has(r));
      const textRuns = runs.filter((r) => !(r instanceof ImageRun) || mathImageRuns.has(r));
      if (imageRuns.length) {
        children.push(new Paragraph({ children: imageRuns, alignment: AlignmentType.CENTER, keepNext: true, keepLines: true, spacing: { before: 140, after: 60 } }));
      }
      const textOnly = textRuns.filter((r) => mathImageRuns.has(r) || r instanceof DocxMath || String(r.text || '').trim().length > 0);
      if (textOnly.length) {
        children.push(markWideMathParagraph(new Paragraph({ children: textOnly, indent: inRefsDocx.value ? { left: 360, hanging: 360 } : { firstLine: 440 }, spacing: { after: 120 } }), textOnly));
      }
    } else if (inRefsDocx.value) {

      children.push(
        new Paragraph({
          children: runs,
          indent: { left: 360, hanging: 360 },
          spacing: { after: 60 }
        })
      );
    } else {
      children.push(
        markWideMathParagraph(new Paragraph({
          children: runs,
          indent: { firstLine: 440 },
          spacing: { after: 120 }
        }), runs)
      );
    }
  }

  const separated = [];
  for (const child of children) {
    if (child instanceof Table && separated[separated.length - 1] instanceof Table) separated.push(new Paragraph({}));
    separated.push(child);
  }
  return separated;
}

function foldFormulaExplanationSymbols(markdown) {
  const blocks = String(markdown || '').split(/\n\s*\n+/);
  const result = [];
  const symbolLatex = (block) => {
    const trimmed = String(block || '').trim();
    const match = trimmed.match(/^\$\$([\s\S]+)\$\$$/) || trimmed.match(/^\$([^$\n]+)\$$/);
    if (!match) return null;
    const latex = match[1].trim();
    if (!latex || latex.length > 48 || /[=<>]|\\(?:frac|sum|int|begin|left|right)\b/.test(latex)) return null;
    return latex;
  };
  const explanation = (block) => /^(?:和\s*)?(?:分别\s*)?(?:表示|为|是|指)|^其中\b/.test(String(block || '').trim());
  const joinSymbols = (items) => {
    const wrapped = items.map((item) => `$${item}$`);
    if (wrapped.length < 2) return wrapped[0];
    return `${wrapped.slice(0, -1).join('、')} 和 ${wrapped[wrapped.length - 1]}`;
  };

  for (let i = 0; i < blocks.length;) {
    const symbols = [];
    let j = i;
    while (j < blocks.length && symbols.length < 4) {
      const latex = symbolLatex(blocks[j]);
      if (!latex) break;
      symbols.push(latex);
      j++;
    }
    if (symbols.length && j < blocks.length && explanation(blocks[j])) {
      let prose = blocks[j].trim();
      if (symbols.length > 1) prose = prose.replace(/^和\s*(?=分别)/, '');
      result.push(`${joinSymbols(symbols)} ${prose}`.trim());
      i = j + 1;
      continue;
    }
    result.push(blocks[i]);
    i++;
  }
  return result.join('\n\n');
}

async function markdownToDocx(markdown, options = {}) {
  const cleanMarkdown = sanitizeXmlText(foldFormulaExplanationSymbols(markdown));
  const withMath = await prepareComplexMath(cleanMarkdown, options.signal);
  const preparedMarkdown = await prepareMarkdownImages(withMath, {
    signal: options.signal,
    conversionCache: options.imageConversionCache
  });
  let children;
  try { children = markdownChildren(preparedMarkdown); }
  finally { inlineBufferCache.clear(); }
  const sections = [];
  let portrait = [];
  const addSection = (items, orientation) => sections.push({
    properties: { page: { size: { width: 11906, height: 16838, orientation }, margin: { top: 900, right: 1000, bottom: 900, left: 1000 } } },
    children: items
  });
  for (const child of children) {
    if (wideMathParagraphs.has(child)) {
      if (portrait.length) addSection(portrait, PageOrientation.PORTRAIT);
      addSection([child], PageOrientation.LANDSCAPE);
      portrait = [];
      continue;
    }
    if (!wideTables.has(child)) { portrait.push(child); continue; }
    const caption = tableCaptions.has(portrait[portrait.length - 1]) ? portrait.pop() : null;
    if (portrait.length) addSection(portrait, PageOrientation.PORTRAIT);
    addSection(caption ? [caption, child] : [child], PageOrientation.LANDSCAPE);
    portrait = [];
  }
  if (portrait.length || !sections.length) addSection(portrait, PageOrientation.PORTRAIT);
  const doc = new Document({
    creator: 'PPtor',
    title: sanitizeXmlText(String(options.title || '')),
    styles: {
      default: {
        document: {
          run: {
            font: DEFAULT_FONT,
            color: '000000'
          }
        }
      }
    },
    numbering: {
      config: [
        {
          reference: 'pptor-numbering',
          levels: [
            {
              level: 0,
              format: 'decimal',
              text: '%1.',
              alignment: 'left',
              style: { paragraph: { indent: { left: 720, hanging: 360 } } }
            }
          ]
        }
      ]
    },
    sections
  });
  return Packer.toBuffer(doc);
}

async function prepareComplexMath(markdown, signal) {
  const supported = new Set([...Object.keys(SYMBOL_MAP), ...FUNCTION_NAMES, ...TEXT_COMMANDS,
    'frac', 'sqrt', 'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
    'quad', 'qquad', 'tag', 'bar', 'hat', 'tilde', 'dot', 'ddot', 'vec', 'acute', 'grave', 'overline', 'underline']);
  const formulas = [...markdown.matchAll(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)(?<!\$)\$(?!\$)[^$\n]+(?<!\\)\$(?!\$)/g)]
    .filter(match => [...match[0].matchAll(/\\([A-Za-z]+)/g)].some(command => !supported.has(command[1])) ||
      /\\(?:bar|hat|tilde|dot|ddot|vec|acute|grave|overline|underline)\s*\{[^}]{2,}/.test(match[0]));
  if (!formulas.length) return markdown;
  const { BrowserWindow } = require('electron');
  const sourceFallback = (formula) => `\uE100PPTOR_MATH_SOURCE_${Buffer.from(formula, 'utf8').toString('base64')}\uE101`;
  if (!BrowserWindow) {
    let result = markdown;
    for (const match of formulas.reverse()) result = result.slice(0, match.index) + sourceFallback(match[0]) + result.slice(match.index + match[0].length);
    return result;
  }
  const win = new BrowserWindow({ show: false, width: 1200, height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true } });
  const destroy = () => { if (!win.isDestroyed()) win.destroy(); };
  try {
    let result = markdown;
    const cache = new Map();
    for (const match of [...formulas].reverse()) {
      const formula = match[0];
      let image = cache.get(formula);
      if (!image) {
        try {
          const display = formula.startsWith('$$');
          const tex = formula.slice(display ? 2 : 1, display ? -2 : -1);
          const math = renderMath(tex, display);
          if (/class="math-source|katex-error/.test(math)) throw new Error('KaTeX could not render the source');
          const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><style>${getKatexCss()}html,body{width:max-content;min-width:0;margin:0;background:white;}#formula{display:inline-block;width:max-content;max-width:none;padding:6px;font-size:24px;}.katex-display{width:max-content;margin:0;}#formula .katex-display > .katex{width:max-content;}#formula .katex-display > .katex > .katex-html > .katex-tag{position:static;left:auto;right:auto;display:inline-block;margin-left:1em;}</style><div id="formula">${math}</div>`;
          await withConversionTimeout(() => win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`), 5000, '公式加载', signal, destroy);
          await withConversionTimeout(() => win.webContents.executeJavaScript('document.fonts.ready.then(() => true)'), 5000, '公式字体', signal, destroy);
          const rect = await win.webContents.executeJavaScript('(() => { const e=document.getElementById("formula");const r=e.getBoundingClientRect();return {x:0,y:0,width:Math.ceil(Math.max(r.width,e.scrollWidth)),height:Math.ceil(Math.max(r.height,e.scrollHeight)),fontSize:parseFloat(getComputedStyle(e).fontSize)||24}; })()');
          const maxCaptureWidth = 10000;
          const maxCaptureHeight = 8000;
          if (!rect.width || !rect.height || rect.width > maxCaptureWidth || rect.height > maxCaptureHeight) {
            throw new Error('formula exceeds controlled capture bounds');
          }
          await withConversionTimeout(() => new Promise(resolve => {
            win.setContentSize(Math.max(64, rect.width + 12), Math.max(64, rect.height + 12));
            win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))').then(resolve);
          }), 3000, '公式窗口调整', signal, destroy);
          const width = rect.width * 0.61;
          const height = rect.height * 0.61;
          const maxWordWidth = display ? LANDSCAPE_IMAGE_WIDTH : 602;
          const maxWordHeight = 650;
          const placementScale = Math.min(1, maxWordWidth / width, maxWordHeight / height);
          const effectiveFontPt = rect.fontSize * 0.75 * placementScale;
          if (effectiveFontPt < 8) throw new Error(`formula ${Math.round(rect.width)}x${Math.round(rect.height)}px would be ${effectiveFontPt.toFixed(1)} pt`);
          const png = await withConversionTimeout(async () => {
            for (let attempt = 0; ; attempt++) {
              if (conversionCancelled(signal)) throw new CancelledError();
              if (win.isDestroyed()) throw new Error('公式窗口已释放');
              try {
                return await win.webContents.capturePage({ x: 0, y: 0, width: rect.width, height: rect.height });
              } catch (error) {
                // 窗口调整后只重试临时合成器错误。
                if (attempt >= 2 || !/UnknownVizError/.test(error?.message || '') || win.isDestroyed()) throw error;
                win.webContents.invalidate();
                await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
              }
            }
          }, 10000, '公式成像', signal, destroy);
          const wideClass = display && width > 602 ? ' math-fallback-wide' : '';
          image = `<img class="math-fallback${wideClass}" src="data:image/png;base64,${png.toPNG().toString('base64')}" width="${width}" height="${height}">`;
        } catch (error) {
          if (conversionCancelled(signal)) throw error;

          console.warn('[docx] 复杂公式已保留为 TeX 源文：', error?.message || error);
          image = sourceFallback(formula);
        }
        cache.set(formula, image);
      }
      result = result.slice(0, match.index) + image + result.slice(match.index + formula.length);
    }
    return result;
  } finally { destroy(); }
}

module.exports = { markdownChildren, markdownToDocx, latexToDocxMath, foldFormulaExplanationSymbols,
  renderSvgImage: (uri, signal) => convertWithBrowserWindow(uri, 'image/svg+xml', signal) };
