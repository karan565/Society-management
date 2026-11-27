/**
 * Draws the maintenance receipt on an A4 pdfkit document. Mirrors the receipt the web app builds in
 * `frontend/src/utils/maintenanceReceipt.js` so the emailed PDF and the in-app PDF look identical.
 * Coordinates are top-left based (pdfkit), points on a 595 x 842 page.
 */
const PAGE_W = 595;
const PAGE_H = 842;

const COLOR = {
    page: '#F5F7FA',
    card: '#FFFFFF',
    border: '#DBE3EB',
    header: '#1A4A6E',
    logoBorder: '#2E7479',
    paid: '#217A61',
    panel: '#E8F0F5',
    statusBg: '#E6F5EF',
    statusText: '#216652',
    text: '#293549',
    muted: '#667587',
    light: '#DBE8F2',
    white: '#FFFFFF',
    total: '#1A4A6E'
};

const ascii = (value) =>
    String(value ?? '')
        .normalize('NFKD')
        .replace(/[^\x20-\x7E]/g, '');

function wrapText(value, maxLength) {
    const lines = [];
    let line = '';
    for (const word of ascii(value).split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (next.length > maxLength && line) {
            lines.push(line);
            line = word;
        } else {
            line = next;
        }
    }
    if (line) lines.push(line);
    return lines;
}

const formatCurrency = (amount) =>
    `INR ${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount))}`;

function formatDate(value) {
    if (!value) return 'Not available';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Not available' : date.toLocaleDateString('en-IN');
}

function billingPeriodOf(month) {
    const date = new Date(`${month}-01T00:00:00`);
    return Number.isNaN(date.getTime()) ? String(month ?? '') : date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

/**
 * @param doc    pdfkit document (A4, margin 0)
 * @param data   { receiptNo, month, amount, paidAt, method, reference, notes, acceptedBy,
 *                 residentName, apartment, email, societyName, address }
 */
export function drawReceipt(doc, data) {
    const societyName = ascii(data.societyName) || 'Society Management';
    const period = billingPeriodOf(data.month);
    const detailLines = [
        ...(data.reference ? wrapText(`Reference: ${data.reference}`, 86).slice(0, 2) : []),
        ...(data.notes ? wrapText(`Notes: ${data.notes}`, 86).slice(0, 2) : []),
        ...(data.acceptedBy ? [`Accepted by: ${ascii(data.acceptedBy).slice(0, 78)}`] : [])
    ];
    // Same vertical layout as the web receipt (its y values count from the page bottom).
    const statusY = Math.max(230, 270 - Math.max(0, detailLines.length - 2) * 12);
    const top = (baseline, size = 10) => PAGE_H - baseline - size * 0.78; // text baseline -> pdfkit top

    const rect = (x, bottomY, w, h, fill, stroke) => {
        const y = PAGE_H - bottomY - h;
        doc.rect(x, y, w, h);
        if (fill && stroke) doc.fillAndStroke(fill, stroke);
        else if (fill) doc.fill(fill);
        else doc.stroke(stroke);
    };
    const hLine = (x1, x2, bottomY, color) => {
        doc.moveTo(x1, PAGE_H - bottomY).lineTo(x2, PAGE_H - bottomY).strokeColor(color).lineWidth(1).stroke();
    };
    const text = (value, x, baseline, { size = 10, bold = false, color = COLOR.text, width, align } = {}) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
        doc.text(ascii(value), x, top(baseline, size), { lineBreak: false, width, align });
    };
    const textRight = (value, rightX, baseline, opts = {}) =>
        text(value, rightX - 300, baseline, { ...opts, width: 300, align: 'right' });
    const label = (value, x, baseline) => text(value, x, baseline, { size: 8, bold: true, color: COLOR.muted });

    rect(0, 0, PAGE_W, PAGE_H, COLOR.page);
    rect(40, 95, 515, 665, COLOR.card, COLOR.border);
    rect(40, 675, 515, 125, COLOR.header);
    rect(72, 717, 48, 48, null, COLOR.logoBorder);
    text((societyName.charAt(0) || 'S').toUpperCase(), 72, 731, { size: 20, bold: true, color: COLOR.white, width: 48, align: 'center' });
    // Name, optional address and subtitle form one block, vertically centred on the logo box and PAID badge (centre y = 101).
    const nameSize = Math.min(18, 318 / (Math.max(1, societyName.length) * 0.52));
    const headerLines = [
        { value: societyName, size: nameSize, bold: true, color: COLOR.white, height: nameSize * 1.2 },
        ...wrapText(data.address, 68).slice(0, 2).map((value) => ({ value, size: 9, color: COLOR.light, height: 12 })),
        { value: 'MAINTENANCE PAYMENT RECEIPT', size: 9, bold: true, color: COLOR.light, height: 12 }
    ];
    const blockHeight = headerLines.reduce((sum, line) => sum + line.height, 0) + (headerLines.length - 1) * 3;
    let lineTop = 103 - blockHeight / 2; // +2: glyphs sit slightly above their line box
    for (const line of headerLines) {
        text(line.value, 137, PAGE_H - lineTop - line.size * 0.78, line);
        lineTop += line.height + 3;
    }
    rect(467, 729, 66, 25, COLOR.paid);
    text('PAID', 467, 738, { size: 10, bold: true, color: COLOR.white, width: 66, align: 'center' });

    label('PAYMENT RECEIPT', 64, 645);
    rect(64, 573, 467, 53, COLOR.panel);
    label('RECEIPT NUMBER', 78, 607);
    text(data.receiptNo, 78, 588, { size: 11, bold: true });
    label('PAYMENT DATE', 267, 607);
    text(formatDate(data.paidAt), 267, 588, { size: 11, bold: true });
    label('BILLING PERIOD', 424, 607);
    text(period, 424, 588, { size: 10, bold: true });

    label('RECEIVED FROM', 64, 543);
    text(data.residentName, 64, 523, { size: 13, bold: true });
    text(`Apartment / Unit: ${data.apartment || 'Not specified'}`, 64, 503);
    text(`Email: ${data.email || 'Not provided'}`, 64, 486);
    hLine(64, 531, 464, COLOR.border);

    rect(64, 431, 467, 29, COLOR.panel);
    label('DESCRIPTION', 76, 442);
    label('PERIOD', 346, 442);
    textRight('AMOUNT', 519, 442, { size: 8, bold: true, color: COLOR.muted });
    text('Society maintenance', 76, 411);
    text(period, 346, 411);
    textRight(formatCurrency(data.amount), 519, 411, { bold: true });
    hLine(64, 531, 396, COLOR.border);

    text('TOTAL AMOUNT PAID', 76, 362, { size: 9, bold: true, color: COLOR.muted });
    textRight(formatCurrency(data.amount), 519, 353, { size: 19, bold: true, color: COLOR.total });
    text(`Payment method: ${data.method || 'Not specified'}`, 77, 333, { bold: true });
    detailLines.forEach((line, index) => text(line, 77, 317 - index * 12, { size: 8, color: COLOR.muted }));

    rect(64, statusY, 467, 28, COLOR.statusBg);
    text('Payment status: Paid and recorded by the society', 77, statusY + 9, { size: 9, bold: true, color: COLOR.statusText });
    hLine(64, 531, statusY - 22, COLOR.border);
    text('Thank you. This receipt confirms the maintenance payment recorded for the period above.', 64, statusY - 44, { size: 9 });
    text('This is a computer-generated receipt and does not require a signature.', 64, statusY - 61, { size: 8, color: COLOR.muted });
    text(societyName, 64, 125, { size: 9, bold: true, color: COLOR.muted });
    textRight(`Generated ${formatDate(new Date().toISOString())}`, 531, 125, { size: 8, color: COLOR.muted });
}