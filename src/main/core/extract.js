'use strict';

const path = require('node:path');

function extractMarkdownFromHtml(html) {
  if (!html || typeof html !== 'string') return '';
  const m = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  let content = m ? m[1] : html;

  content = content.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const { decodeHtmlEntities } = require('./markdown');
  const math = [];
  const katexStart = /<span\b[^>]*class="katex"[^>]*>/gi;
  let match;
  while ((match = katexStart.exec(content))) {
    const tags = /<\/?span\b[^>]*>/gi;
    tags.lastIndex = match.index + match[0].length;
    let depth = 1;
    let end = tags.lastIndex;
    let tag;
    while (depth && (tag = tags.exec(content))) {
      depth += /^<\/span/i.test(tag[0]) ? -1 : 1;
      end = tags.lastIndex;
    }
    if (depth) continue;
    const block = content.slice(match.index, end);
    const annotation = block.match(/<annotation\b[^>]*encoding="application\/x-tex"[^>]*>([\s\S]*?)<\/annotation>/i);
    if (!annotation) continue;
    const delimiter = /<math\b[^>]*display="block"/i.test(block) ? '$$' : '$';
    const tex = decodeHtmlEntities(annotation[1]);
    const restored = delimiter === '$$' ? `\n\n$$${tex}$$\n\n` : `$${tex}$`;
    math.push(restored);
    const token = `\uE102${math.length - 1}\uE103`;
    content = content.slice(0, match.index) + token + content.slice(end);
    katexStart.lastIndex = match.index + token.length;
  }

  const tables = [];
  content = content.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => {
    tables.push(table);
    return `\n\n\uE100${tables.length - 1}\uE101\n\n`;
  });

  content = content.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, text) => {
    return `\n\n${'#'.repeat(Number(level))} ${text.replace(/<[^>]+>/g, '').trim()}\n\n`;
  });

  content = content.replace(/<img\b[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[^>]*>/gi, (_m, src, alt) => {
    return `\n\n![${alt}](${src})\n\n`;
  });
  content = content.replace(/<img\b[^>]*alt="([^"]*)"[^>]*src="([^"]+)"[^>]*>/gi, (_m, alt, src) => {
    return `\n\n![${alt}](${src})\n\n`;
  });
  content = content.replace(/<img\b[^>]*src="([^"]+)"[^>]*>/gi, (_m, src) => {
    return `\n\n![](${src})\n\n`;
  });

  content = content.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_m, text) => {
    const clean = text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
    return clean ? `\n\n${clean}\n\n` : '';
  });

  content = content.replace(/<pre><code(?:\s+class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/gi, (_m, lang, code) => {
    const decoded = code.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    return `\n\n\`\`\`${lang || ''}\n${decoded}\n\`\`\`\n\n`;
  });

  content = content.replace(/<br\s*\/?>/gi, '\n');
  content = content.replace(/<\/?[^>]+(>|$)/g, '');

  return decodeHtmlEntities(content)
    .replace(/\uE100(\d+)\uE101/g, (_m, index) => tables[Number(index)])
    .replace(/\uE102(\d+)\uE103/g, (_m, index) => math[Number(index)])
    .replace(/\n{3,}/g, '\n\n').trim();
}

function extractMarkdownFromDocx(docxBuffer) {
  if (!docxBuffer || !Buffer.isBuffer(docxBuffer)) return '';
  try {
    const { unzip } = require('./zip');
    const entries = unzip(docxBuffer);
    const docEntry = entries.find((e) => e.name === 'word/document.xml');
    if (!docEntry) return '';

    const relsEntry = entries.find((e) => e.name === 'word/_rels/document.xml.rels');
    const relsMap = new Map();
    if (relsEntry) {
      const relsXml = relsEntry.data.toString('utf8');
      const relMatches = relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*>/gi);
      for (const m of relMatches) {
        const id = m[1];
        let target = m[2];
        if (!target.startsWith('word/')) target = 'word/' + target.replace(/^\/?/, '');
        relsMap.set(id, target);
      }
    }

    const mediaMap = new Map();
    for (const entry of entries) {
      if (entry.name.startsWith('word/media/')) {
        const ext = path.extname(entry.name).toLowerCase().slice(1);
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext || 'png'}`;
        mediaMap.set(entry.name, `data:${mime};base64,${entry.data.toString('base64')}`);
      }
    }

    const xml = docEntry.data.toString('utf8');
    const { decodeHtmlEntities } = require('./markdown');
    const mathToTex = (mathXml) => {
      const tree = { name: '', children: [] };
      const stack = [tree];
      for (const token of mathXml.match(/<[^>]+>|[^<]+/g) || []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        if (token.startsWith('<')) {
          const node = { name: (token.match(/^<([\w:]+)/) || [])[1], tag: token, children: [] };
          stack[stack.length - 1].children.push(node);
          if (!token.endsWith('/>')) stack.push(node);
        } else stack[stack.length - 1].children.push(decodeHtmlEntities(token));
      }
      const tex = (node) => {
        if (typeof node === 'string') return node;
        const child = name => tex(node.children.find(c => c.name === `m:${name}`) || { children: [] });
        const all = () => node.children.map(tex).join('');
        if (/Pr$/.test(node.name || '')) return '';
        if (node.name === 'm:f') return `\\frac{${child('num')}}{${child('den')}}`;
        if (node.name === 'm:sSub') return `{${child('e')}}_{${child('sub')}}`;
        if (node.name === 'm:sSup') return `{${child('e')}}^{${child('sup')}}`;
        if (node.name === 'm:sSubSup') return `{${child('e')}}_{${child('sub')}}^{${child('sup')}}`;
        if (node.name === 'm:rad') return `\\sqrt${child('deg') ? `[${child('deg')}]` : ''}{${child('e')}}`;
        if (node.name === 'm:d') {
          const props = node.children.find(c => c.name === 'm:dPr');
          const char = (name, fallback) => (props?.children.find(c => c.name === `m:${name}`)?.tag.match(/m:val="([^"]*)"/) || [null, fallback])[1];
          const open = decodeHtmlEntities(char('begChr', '('));
          const close = decodeHtmlEntities(char('endChr', ')'));
          const delimiter = value => value === '{' || value === '}' ? `\\${value}` : value;
          return `${delimiter(open)}${child('e')}${delimiter(close)}`;
        }
        return all();
      };
      return tex(tree);
    };
    const paragraphContent = block => [...block.matchAll(/<m:oMath\b[\s\S]*?<\/m:oMath>|<a:blip\b[^>]*>|<w:t\b[^>]*>[\s\S]*?<\/w:t>|<w:(?:br|tab)\b[^>]*\/>/gi)].map(item => {
      const token = item[0];
      if (token.startsWith('<m:oMath')) return `$${mathToTex(token)}$`;
      if (token.startsWith('<a:blip')) {
        const id = (token.match(/r:embed="([^"]+)"/) || [])[1];
        const image = mediaMap.get(relsMap.get(id));
        return image ? ` ![图片](${image}) ` : '';
      }
      if (/^<w:(br|tab)\b/.test(token)) return ' ';
      return decodeHtmlEntities(token.replace(/<[^>]+>/g, ''));
    }).join('');
    const blockMatches = xml.matchAll(/<(w:p|w:tbl)\b[\s\S]*?<\/\1>/gi);
    const lines = [];

    for (const bm of blockMatches) {
      const tag = bm[1];
      const blockXml = bm[0];

      if (tag === 'w:p') {
        const styleMatch = blockXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
        const style = styleMatch ? styleMatch[1].toLowerCase() : '';
        let prefix = '';
        if (style.includes('heading1') || style.includes('title')) prefix = '# ';
        else if (style.includes('heading2')) prefix = '## ';
        else if (style.includes('heading3')) prefix = '### ';

        const text = paragraphContent(blockXml);
        if (text.trim()) {
          lines.push(prefix ? `${prefix}${text.trim()}` : text.trim());
        }
      } else if (tag === 'w:tbl') {
        const rowMatches = blockXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/gi) || [];
        const tableRows = [];
        for (const rm of rowMatches) {
          const cellMatches = rm.match(/<w:tc\b[\s\S]*?<\/w:tc>/gi) || [];
          const cells = [];
          for (const cm of cellMatches) {
            cells.push(paragraphContent(cm).trim().replace(/\|/g, '\\|'));
            const span = Number((cm.match(/<w:gridSpan\b[^>]*w:val="(\d+)"/) || [null, 1])[1]);
            for (let column = 1; column < span; column++) cells.push('');
          }
          if (cells.length > 0) {
            tableRows.push(cells);
          }
        }
        if (tableRows.length > 0) {
          const header = tableRows[0];
          lines.push(`| ${header.join(' | ')} |\n| ${header.map(() => '---').join(' | ')} |`);
          for (let r = 1; r < tableRows.length; r++) {
            lines.push(`| ${tableRows[r].join(' | ')} |`);
          }
        }
      }
    }

    return lines.join('\n\n');
  } catch (err) {
    console.warn('[extract] 从 docx 提取内容失败：', err.message);
    return '';
  }
}

module.exports = { extractMarkdownFromHtml, extractMarkdownFromDocx };
