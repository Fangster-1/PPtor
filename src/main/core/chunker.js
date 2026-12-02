'use strict';

const { isTableRow, isTableStart } = require('./markdown-table');
const { openingFence, closesFence } = require('./code-fence');

const { estimateTokens } = require('./context');

function isTranslatable(content) {
  const s = content.trim();
  if (!s) return false;

  if (!s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<img\b[^>]*>/gi, '')
    .replace(/^[（(]?\s*[a-h]\s*[)）]?\s*$/gim, '').trim()) return false;
  if (/^\$\$[\s\S]*\$\$$/.test(s)) return false;
  if (/^(```|~~~)[\s\S]*\1$/.test(s)) return false;
  if (/^<!--[\s\S]*-->$/.test(s)) return false;

  if (!/\p{L}/u.test(s.replace(/<[^>]*>/g, '').replace(/\$[^$]*\$/g, ''))) return false;

  return true;
}

const { normalizedSectionHeading, isReferencesHeading, isAppendixHeading, endsReferences } = require('./paper-sections');

function isFrontMatterBoundary(value) {
  const heading = normalizedSectionHeading(value);
  return /^(?:abstract|summary|keywords?|introduction)\b/i.test(heading) ||
    /^(?:摘要|关键词|引言|绪论)(?:$|[：:\s])/i.test(heading);
}

function isFrontMatterDecoration(value) {
  const text = String(value || '').trim();
  return /^#{1,6}\s/.test(text) || !text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<img\b[^>]*>/gi, '').trim();
}

function isAuthorMetadata(content, { frontMatter = false, blockIndex = 0 } = {}) {
  const source = String(content || '').trim();
  if (!source) return false;
  const text = source
    .replace(/<\/?(?:sup|sub)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_`#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const hasEmail = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(text);
  const hasOrcid = /\bORCID\b/i.test(text);
  const labelledContact = /^(?:corresponding author|author(?:s)?\s*(?:address|affiliation|email)|e-?mail|orcid)\s*[：:]/i.test(text) ||
    /^(?:通讯作者|作者单位|作者地址|电子邮箱|邮箱|作者标识)\s*[：:]/.test(text);
  const sentenceLike = /[!?。！？]/.test(text) || /[.!?]\s+\p{Lu}/u.test(text);
  const shortContactLine = text.length <= 180 && !sentenceLike && text.split(/\s+/).length <= 18;
  const emailRemainder = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/ig, ' ').replace(/\b(?:email|e-mail|correspondence)\b/ig, ' ').trim();
  const emailRemainderWords = emailRemainder.split(/\s+/).filter(Boolean);
  const nameOnly = /^[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+){0,3}$/u.test(emailRemainder);
  if (labelledContact || (hasEmail && shortContactLine && (emailRemainderWords.length === 0 || nameOnly))
    || (hasOrcid && shortContactLine && emailRemainderWords.length <= 2)) return true;

  if (/^#(?!#)[ \t]+\S[^\r\n]*$/.test(source)) return false;

  const weakMeta = /\b(?:corresponding author|correspondence|author address|affiliations?)\b/i.test(text);
  if (weakMeta) {
    const shortBlock = text.length <= 120;
    const noSentenceBreak = !/[.!?。！？；;]/.test(text) && (text.match(/[.!?]\s+\p{Lu}/gu) || []).length === 0;
    const narrativeLead = /^(?:the|a|an|this|these|those|we|our|they|it|in|during|for|please)\b/i.test(text);
    if (shortBlock && noSentenceBreak && !narrativeLead) return true;
  }
  if (!frontMatter || blockIndex === 0) return false;

  const narrativeLead = /^(?:the|a|an|this|these|those|we|our|they|it|in|during)\b/i.test(text);
  const hasAffiliationMarker = /^\s*<sup\b[^>]*>[\s\S]*?<\/sup>/i.test(source);
  const shortMetadataLine = text.length <= 180 && !sentenceLike && (!narrativeLead || hasAffiliationMarker);

  const initialNamePattern = /\b(?:[A-Z]\.\s*[-–]?\s*){1,4}[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+){0,2}\b/gu;
  const authorLine = source.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '').replace(/[*†‡]/g, '');
  const initialNames = authorLine.match(initialNamePattern) || [];
  const remaining = authorLine.replace(initialNamePattern, '').replace(/\band\b/gi, '').replace(/[\s,，;&]/g, '');
  if (initialNames.length >= 2 && !remaining) return true;

  const hasAffiliation = /\b(?:university|college|institute|institution|department|school|faculty|academy|laborator(?:y|ies)|centre|center|hospital|campus|research unit)\b/i.test(text);
  const hasAddress = /\b(?:road|street|avenue|boulevard|district|province|state|county|city|postal|postcode|zip)\b/i.test(text);
  if (shortMetadataLine && (hasAffiliation || hasAddress)) return true;

  const hadAuthorMarker = /<sup\b|\*|†|‡/i.test(source);
  const withoutInitialDots = text.replace(/\b([A-Z])\./g, '$1');
  const looksLikeSentence = /[!?。！？]/.test(withoutInitialDots) ||
    /\b(?:of|on|for|using|based|study|analysis|effect|effects|impact|impacts)\b/i.test(withoutInitialDots);
  const namePattern = /\b[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+(?:\s+(?:[A-Z]\.?|[A-ZÀ-ÖØ-Þ][\p{L}'’\-]+)){1,3}\b/gu;
  const nameCount = (text.match(namePattern) || []).length;
  const shortSingleName = nameCount === 1 && text.split(/\s+/).length <= 5;
  return !looksLikeSentence && nameCount > 0 &&
    (hadAuthorMarker || shortSingleName || nameCount > 1 || /[,;&]|\band\b/i.test(text));
}

function splitMarkdown(markdown, options = {}) {
  const maxTokens = options.maxTokens || 1200;
  const hardLimit = Math.round(maxTokens * 1.6);

  const lines = String(markdown).split(/\r?\n/);
  const segments = [];
  let nextSegmentSeparator = '';

  let buf = [];
  let bufTokens = 0;
  let inFence = false;
  let fenceMarker = '';
  let inMath = false;
  let inHtmlTable = false;
  let inMdTable = false;
  let inRefs = false;
  let inFrontMatter = true;
  let frontMatterBlocks = 0;


  const isCaption = (str) => {
    const s = str.trim();
    return /^\s*(?:[*_~`#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:图|表|表格|Figure|Fig\.|Table|Tab\.)\s*(?:[SsAaBbCcDdEeFf]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i.test(s);
  };

  const flush = (protectedBlock = false) => {
    if (!buf.length) return;

    const raw = buf.join('\n');
    const trailing = (raw.match(/\n+$/) || [''])[0];
    const content = trailing ? raw.slice(0, raw.length - trailing.length) : raw;
    const heading = content.trim();

    if (isReferencesHeading(heading)) {
      inRefs = true;
    } else if (endsReferences(heading)) {
      inRefs = false;
    }

    const wasFrontMatter = inFrontMatter;
    const currentFrontMatterBlock = frontMatterBlocks;
    const authorMetadata = isAuthorMetadata(content, {
      frontMatter: wasFrontMatter,
      blockIndex: currentFrontMatterBlock
    });
    segments.push({
      id: segments.length,
      content,
      trailing,
      separatorBefore: nextSegmentSeparator,
      tokens: bufTokens,
      translatable: protectedBlock || inRefs || authorMetadata ? false : isTranslatable(content)
    });
    nextSegmentSeparator = '\n';
    if (wasFrontMatter && content.trim()) {
      frontMatterBlocks += 1;

      if (currentFrontMatterBlock > 0 && !authorMetadata && !isFrontMatterDecoration(content)) inFrontMatter = false;
    }

    buf = [];
    bufTokens = 0;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const t = line.trim();
    const safe = !inFence && !inMath && !inHtmlTable && !inMdTable;

    if (safe && inFrontMatter && t && buf.length) {
      const nonEmpty = buf.filter((item) => item.trim());
      if (nonEmpty.length === 1 && /^#{1,6}\s+/.test(nonEmpty[0].trim())) flush();
    }

if (safe && /^(```|~~~)/.test(t)) {
      flush();
      inFence = true;
      fenceMarker = openingFence(t);
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;
      continue;
    }
    if (inFence) {
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;
      if (closesFence(t, fenceMarker)) {
        inFence = false;
        flush(true);
      }
      continue;
    }

    if (inMath || (safe && t.startsWith('$$'))) {
      const opening = !inMath;
      if (opening) flush();
      const start = opening ? line.indexOf('$$') + 2 : 0;
      const close = line.indexOf('$$', start);
      const suffix = close < 0 ? '' : line.slice(close + 2);
      const hasProse = Boolean(suffix.trim());
      const mathLine = hasProse ? line.slice(0, close + 2) : line;
      buf.push(mathLine);
      bufTokens += estimateTokens(mathLine) + 1;
      inMath = close < 0;
      if (!inMath) flush(true);
      if (hasProse) {
        nextSegmentSeparator = suffix.match(/^[ \t]*/)[0];
        lines[idx] = suffix.slice(nextSegmentSeparator.length);
        idx--;
      }
      continue;
    }

    if (safe && /<table\b/i.test(t)) {
      if (bufTokens >= maxTokens * 0.4) flush();
      if (!/<\/table\s*>/i.test(t)) {
        inHtmlTable = true;
      }
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;
      continue;
    }
    if (inHtmlTable) {
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;
      if (/<\/table\s*>/i.test(t)) {
        inHtmlTable = false;
        if (bufTokens >= maxTokens * 0.6) flush();
      }
      continue;
    }

const nextLine = idx + 1 < lines.length ? lines[idx + 1] : '';

    if (safe && inFrontMatter && t && isFrontMatterBoundary(t)) {
      flush();
      inFrontMatter = false;
    }
    const isMdTableStart = safe && isTableStart(line, nextLine);
    if (isMdTableStart) {
      if (bufTokens >= maxTokens * 0.4) flush();
      inMdTable = true;
    }
    if (inMdTable) {
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;

      const nextT = nextLine.trim();
      if (!nextT || !isTableRow(nextLine)) {
        inMdTable = false;
        if (bufTokens >= maxTokens * 0.6) flush();
      }
      continue;
    }

if (safe && isCaption(t) && idx + 1 < lines.length) {
      const nextIsTable = isTableStart(nextLine, lines[idx + 2]) || /<table\b/i.test(nextLine);
      if (nextIsTable && bufTokens >= maxTokens * 0.3) {
        flush();
      }
    }

if (safe && (isReferencesHeading(t) || isAppendixHeading(t) || (inRefs && endsReferences(t)))) {
      flush();
      buf.push(line);
      bufTokens += estimateTokens(line) + 1;
      flush();
      continue;
    }

buf.push(line);
    bufTokens += estimateTokens(line) + 1;

    if (safe && inFrontMatter && !t) {
      flush();
    } else if (safe && !t && (options.preserveParagraphs === true || bufTokens >= maxTokens * 0.6)) {
      flush();
    } else if (safe && bufTokens >= hardLimit) {

      while (safe && bufTokens >= hardLimit) {
      const joined = buf.join('\n');
      const targetTokens = Math.max(1, maxTokens * 0.72);
      const targetIndex = Math.max(1, Math.min(joined.length - 1,
        Math.floor(joined.length * Math.min(0.9, targetTokens / Math.max(1, bufTokens)))));
      const prefix = joined.slice(0, targetIndex);
      const sentenceBreaks = [...prefix.matchAll(/[\u3002\uff01\uff1f.!?]["'”』）)]?(?:\s+|$)/g)];
      let cutIndex = sentenceBreaks.length
        ? sentenceBreaks[sentenceBreaks.length - 1].index + sentenceBreaks[sentenceBreaks.length - 1][0].length
        : 0;
      if (cutIndex < targetIndex * 0.4) {
        const whitespace = prefix.lastIndexOf(' ');
        cutIndex = whitespace >= targetIndex * 0.4 ? whitespace + 1 : targetIndex;
      }

      const protectedRanges = [
        ...[...joined.matchAll(/(`+)([^`\r\n]*?)\1/g)].map(match => ({ start: match.index, end: match.index + match[0].length })),
        ...[...joined.matchAll(/\$\$[\s\S]*?\$\$|(?<!\\)\$(?!\$)[^$\n]+(?<!\\)\$(?!\$)/g)]
          .map(match => ({ start: match.index, end: match.index + match[0].length }))
      ];
      const protectedRange = protectedRanges.find(range => cutIndex > range.start && cutIndex < range.end);
      if (protectedRange) {
        const before = protectedRange.start;
        const after = protectedRange.end;
        if (before >= targetIndex * 0.4) cutIndex = before;
        else if (after >= joined.length) {
          flush();
          continue;
        } else cutIndex = after;
      }

      const head = joined.slice(0, cutIndex);
      // 切点后的换行留给下一段，保证原文可完整重组。
      const tail = joined.slice(cutIndex);
      if (!head || !tail) {
        flush();
        continue;
      }
      buf = tail.split('\n');
      bufTokens = buf.reduce((n, l) => n + estimateTokens(l) + 1, 0);
      const trailing = (head.match(/\n+$/) || [''])[0];
      const content = trailing ? head.slice(0, head.length - trailing.length) : head;
      segments.push({
        id: segments.length,
        content,
        trailing,
        separatorBefore: nextSegmentSeparator,
        tokens: estimateTokens(content),
        translatable: inRefs || isAuthorMetadata(content, {
          frontMatter: inFrontMatter,
          blockIndex: frontMatterBlocks
        }) ? false : isTranslatable(content)
      });
      nextSegmentSeparator = '';
      }
    }
  }

  flush(inFence || inMath);
  return segments;
}

function reassemble(segments, translations) {
  return segments
    .map((seg, index) => {
      const translated = seg.translatable ? translations.get(seg.id) : null;
      const body = translated != null && translated.trim() ? translated : seg.content;
      const separator = index === 0 ? '' : (seg.separatorBefore ?? '\n');
      return separator + body + seg.trailing;
    })
    .join('');
}

function buildBilingual(segments, translations, opts = {}) {
  const mark = opts.separator || '> **[译]**';
  const out = [];

  for (const seg of segments) {
    const translated = seg.translatable ? translations.get(seg.id) : null;
    const hasTranslation = translated != null && translated.trim() && translated.trim() !== seg.content.trim();

    if (!hasTranslation) {
      out.push(seg.content + seg.trailing);
      continue;
    }

    if (!seg.content.trim()) {
      out.push(seg.content + seg.trailing);
      continue;
    }

    const quoted = translated
      .trim()
      .split(/\r?\n/)
      .map((l) => (l.trim() ? `> ${l}` : '>'))
      .join('\n');

    out.push(`${seg.content}\n\n${mark}\n${quoted}${seg.trailing || '\n'}`);
  }

  return out.join('\n');
}

module.exports = { splitMarkdown, reassemble, buildBilingual, estimateTokens, isTranslatable, isReferencesHeading, isAppendixHeading, isAuthorMetadata };
