'use strict';

function normalizedSectionHeading(value) {
  return String(value || '')
    .trim()
    .replace(/^#{0,6}\s*/, '')
    .replace(/^\d+[.\s]*/, '')
    .trim();
}

function isReferencesHeading(value) {
  const heading = normalizedSectionHeading(value);

  return /^(?:references|bibliography|literature cited)(?:\b[\s\d.\-–—:：]*)?$/i.test(heading) ||
    /^(?:参考文献|引用文献)[\s\d.\-–—:：]*$/.test(heading);
}

function isAppendixHeading(value) {
  const heading = normalizedSectionHeading(value);
  return /^(?:appendix|appendices|supplementary)(?:\b|[\s\d.\-–—])/i.test(heading) ||
    /^(?:附录|补充材料)(?:$|[\s（(A-Za-z0-9一二三四五六七八九十])/i.test(heading);
}

function endsReferences(value) {
  if (isAppendixHeading(value)) return true;
  const heading = String(value || '').trim();
  // 无标题标记时保留序号，避免误判文献条目。
  const title = /^#{1,6}\s/.test(heading) ? normalizedSectionHeading(heading) : heading;
  return /^(?:acknowledg(?:e)?ments?|author contributions?|competing interests?|conflicts? of interest|additional information|funding|data availability|致谢|作者贡献|利益冲突(?:声明)?|其他信息|补充信息|经费支持|资金支持|数据可用性)[：:]?$/i.test(title);
}

module.exports = { normalizedSectionHeading, isReferencesHeading, isAppendixHeading, endsReferences };
