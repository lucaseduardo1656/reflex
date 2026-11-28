import PDFDocument from 'pdfkit';

// As fontes padrão do PDF só cobrem Latin-1; remove emoji e afins para não virar lixo.
const safe = (s = '') =>
  s.toString()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '')
    .trim();

/**
 * Gera um checklist em PDF.
 * @param {{title: string, items: (string|{text:string, done?:boolean})[], notes?: string, subtitle?: string}} opts
 * @returns {Promise<Buffer>}
 */
export function checklistPdf({ title, items, notes, subtitle }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: safe(title) } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const accent = '#2f6f5e';
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    doc.font('Helvetica-Bold').fontSize(22).fillColor('#1d1d1f').text(safe(title) || 'Checklist');
    if (subtitle) doc.moveDown(0.2).font('Helvetica').fontSize(11).fillColor('#6b6b70').text(safe(subtitle));
    doc.moveDown(0.6);
    doc.moveTo(doc.x, doc.y).lineTo(doc.x + width, doc.y).lineWidth(1.5).strokeColor(accent).stroke();
    doc.moveDown(1);

    const box = 12;
    for (const raw of items) {
      const item = typeof raw === 'string' ? { text: raw } : raw;
      const text = safe(item.text);
      if (!text) continue;

      const h = doc.font('Helvetica').fontSize(12).heightOfString(text, { width: width - box - 12 });
      if (doc.y + Math.max(h, box) > doc.page.height - doc.page.margins.bottom) doc.addPage();

      const y = doc.y;
      const x = doc.page.margins.left;
      doc.roundedRect(x, y + 1, box, box, 2).lineWidth(1).strokeColor('#8a8a8e').stroke();
      if (item.done) {
        doc.moveTo(x + 2.5, y + 7).lineTo(x + 5.5, y + 10.5).lineTo(x + 10, y + 3.5)
          .lineWidth(1.6).strokeColor(accent).stroke();
      }
      doc.fillColor('#1d1d1f').text(text, x + box + 12, y, { width: width - box - 12 });
      doc.x = x;
      doc.moveDown(0.55);
    }

    if (notes) {
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(12).fillColor(accent).text('Observações');
      doc.moveDown(0.3).font('Helvetica').fontSize(11).fillColor('#3a3a3c').text(safe(notes), { width });
    }

    doc.end();
  });
}

export const slugify = (s) =>
  safe(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'checklist';
