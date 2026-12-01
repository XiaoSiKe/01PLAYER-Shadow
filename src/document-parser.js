const maxTextBytes = 512 * 1024;
const encoder = new TextEncoder();

async function readPdf(bytes) {
  const [pdf, { default: workerSrc }] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdf.GlobalWorkerOptions.workerSrc = workerSrc;
  const loading = pdf.getDocument({
    data: bytes,
    isEvalSupported: false,
    useWasm: false,
    cMapUrl: new URL(
      import.meta.env.BASE_URL + 'pdf-assets/cmaps/',
      location.origin,
    ).href,
    cMapPacked: true,
    standardFontDataUrl: new URL(
      import.meta.env.BASE_URL + 'pdf-assets/standard_fonts/',
      location.origin,
    ).href,
  });
  try {
    const doc = await loading.promise;
    if (doc.numPages > 200) throw Error('每次最多解析 200 页，请分卷处理。');
    const pages = [];
    let total = 0;
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const { items } = await page.getTextContent();
      const text = items
        .map((i) =>
          i.str === undefined ? '' : i.str + (i.hasEOL ? '\n' : ' '),
        )
        .join('')
        .trim();
      total += encoder.encode(text).length;
      if (total > maxTextBytes) throw Error('正文超过 512 KiB，请分卷导入。');
      if (text) pages.push(text);
      page.cleanup();
    }
    return pages.join('\n\n');
  } catch (e) {
    if (e.name === 'PasswordException')
      throw Error('PDF 受密码保护，请先解锁。');
    throw e;
  } finally {
    await loading.destroy();
  }
}

async function readDocx(bytes) {
  const { unzipSync, strFromU8 } = await import('fflate');
  const path = 'word/document.xml';
  const files = unzipSync(bytes, {
    filter(file) {
      if (file.name !== path) return false;
      if (file.originalSize > 5 * 1024 * 1024)
        throw Error('DOCX 正文过大，请分卷处理。');
      return true;
    },
  });
  if (!files[path]) throw Error('未找到有效的 DOCX 正文。');
  const xml = new DOMParser().parseFromString(
    strFromU8(files[path]),
    'application/xml',
  );
  if (xml.querySelector('parsererror')) throw Error('DOCX 文档格式无效。');
  return [...xml.getElementsByTagNameNS('*', 'p')]
    .map((p) =>
      [...p.getElementsByTagNameNS('*', 't')]
        .map((t) => t.textContent)
        .join(''),
    )
    .join('\n');
}

export async function parseOfficeDocument(file) {
  if (file.size > 12 * 1024 * 1024)
    throw Error('每份 PDF 或 DOCX 最大 12 MiB，请分卷处理。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const raw = /\.pdf$/i.test(file.name)
    ? await readPdf(bytes)
    : await readDocx(bytes);
  const text = raw.trim();
  if (!text) throw Error('没有提取到正文。扫描件请先做 OCR，再导入文字版。');
  if (encoder.encode(text).length > maxTextBytes)
    throw Error('正文超过 512 KiB，请分卷导入。');
  const title = file.name.replace(/\.(pdf|docx)$/i, '').slice(0, 140);
  const parts = text.match(/[\s\S]{1,12000}/gu);
  return parts.map((chunk, i) => ({
    title:
      parts.length === 1 ? title : title + ' · ' + (i + 1) + '/' + parts.length,
    text: chunk,
    source: file.name.slice(0, 200),
  }));
}
