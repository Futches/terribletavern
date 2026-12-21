// The printed menu as a real PDF, for Safari on the Mac, iPhone and iPad.
//
// Safari cannot be trusted to break a printed web page: it decides where the
// breaks go for a page at 100% and then cuts the paper at whatever scale is in
// force, so at 98% the last drink on page 1 leaves its ingredients on page 2.
// Here the pages are laid out by this file, and a drink is only ever placed
// whole. Printing the finished PDF at any scale shrinks whole pages.
//
// Each page is drawn at 300 dpi (that keeps Copperplate, which a website is
// not able to embed in a PDF) with the same words underneath as invisible
// text, so the PDF can still be searched and read aloud.
const TavernPDF = (() => {
  // Letter paper. One unit is 0.8pt, which is the size Safari printed at.
  const W = 765, H = 990, PT = 0.8, DPI = 300;
  const LEFT = 77, RIGHT = 688, MID = (LEFT + RIGHT) / 2, WIDE = RIGHT - LEFT;
  const TOP = 58, BOTTOM = 938;          // where drinks may go on a page
  const FOOT = 918;                      // the footer's rule, on the last page
  const BODY = "'Copperplate','Copperplate Gothic Light','Baskerville',serif";

  const STYLE = {
    title: { font: "700 48px 'Cinzel',serif", size: 48, space: 9.6 },
    sub:   { font: `400 13.6px ${BODY}`, size: 13.6, space: 1.36 },
    head:  { font: `700 14.4px ${BODY}`, size: 14.4, space: 4.32 },
    name:  { font: `700 15.2px ${BODY}`, size: 15.2, space: 1.82 },
    ing:   { font: `400 12.5px ${BODY}`, size: 12.5, space: 0.75 },
    foot:  { font: `400 11.2px ${BODY}`, size: 11.2, space: 0.9 }
  };
  const ING_LINE = 19;

  // Letter by letter, because canvas letterSpacing is missing in older Safari.
  function width(ctx, text, st) {
    ctx.font = st.font;
    let w = 0;
    for (const ch of text) w += ctx.measureText(ch).width + st.space;
    return w ? w - st.space : 0;
  }

  function wrap(ctx, text, st, max) {
    const lines = [];
    let line = '';
    text.split(/\s+/).filter(Boolean).forEach(word => {
      const longer = line ? line + ' ' + word : word;
      if (line && width(ctx, longer, st) > max) { lines.push(line); line = word; }
      else line = longer;
    });
    if (line) lines.push(line);
    return lines;
  }

  // Decide what goes on which page. A block is a drink, or a heading with its
  // first drink, and is never divided.
  function layout(ctx, menu) {
    const blocks = [];
    menu.groups.forEach(g => g.drinks.forEach((d, i) => {
      const lines = wrap(ctx, d.ingredients, STYLE.ing, WIDE);
      const names = wrap(ctx, d.name, STYLE.name, WIDE);
      const heading = i === 0 ? g.category : null;
      blocks.push({ heading, names, lines,
        height: (heading ? 48 : 0) + names.length * 20 + 5 + lines.length * ING_LINE });
    }));

    const pages = [[]];
    let y = 169;                          // under the title on page 1
    const gap = b => (b.heading ? 26 : 17);
    blocks.forEach(b => {
      const page = pages[pages.length - 1];
      let at = page.length ? y + gap(b) : y;
      if (page.length && at + b.height > BOTTOM) {
        pages.push([]);
        at = TOP;
      }
      pages[pages.length - 1].push({ block: b, y: at });
      y = at + b.height;
    });
    // The footer needs room on the last page, and never gets a page to itself.
    const last = pages[pages.length - 1];
    if (y > FOOT - 10 && last.length > 1) {
      const moved = last.pop();
      pages.push([{ block: moved.block, y: TOP }]);
    }
    return pages;
  }

  function loadLogo(src) {
    return new Promise(done => {
      const img = new Image();
      img.onload = () => done(img);
      img.onerror = () => done(null);     // a menu without the wolf beats no menu
      img.src = src;
    });
  }

  function drawPage(ctx, menu, items, first, last, logo) {
    const words = [];                     // for the invisible text layer
    ctx.setTransform(DPI * PT / 72, 0, 0, DPI * PT / 72, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ctx.strokeStyle = '#000';
    ctx.textBaseline = 'alphabetic';

    const put = (text, st, x, y, align) => {
      const w = width(ctx, text, st);
      let at = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
      words.push({ text, x: at, y, size: st.size });
      for (const ch of text) {
        ctx.fillText(ch, at, y);
        at += ctx.measureText(ch).width + st.space;
      }
    };

    if (first) {
      const room = WIDE - 80;
      const full = width(ctx, 'Terrible Tavern', STYLE.title);
      const k = Math.min(1, room / full);
      put('Terrible Tavern', { font: `700 ${48 * k}px 'Cinzel',serif`, size: 48 * k,
                               space: STYLE.title.space * k }, LEFT, 97);
      put(wrap(ctx, menu.subtitle, STYLE.sub, room)[0] || '', STYLE.sub, LEFT, 128);
      if (logo) {
        const s = Math.min(68 / logo.width, 68 / logo.height);
        ctx.drawImage(logo, RIGHT - logo.width * s, 95 - logo.height * s / 2,
                      logo.width * s, logo.height * s);
      }
      ctx.fillRect(LEFT, 147, WIDE, 2);
    }

    items.forEach(({ block, y }) => {
      if (block.heading) {
        ctx.lineWidth = 1.5;
        ctx.strokeRect(LEFT + 0.75, y + 0.75, WIDE - 1.5, 30.5);
        put(block.heading, STYLE.head, MID, y + 21, 'center');
        y += 48;
      }
      block.names.forEach(t => { put(t, STYLE.name, MID, y + 14, 'center'); y += 20; });
      y += 5;
      block.lines.forEach(t => { put(t, STYLE.ing, MID, y + 13, 'center'); y += ING_LINE; });
    });

    if (last) {
      ctx.fillRect(LEFT, FOOT, WIDE, 1);
      put('terribletavern.com', STYLE.foot, LEFT, FOOT + 18);
      put(menu.date, STYLE.foot, RIGHT, FOOT + 18, 'right');
    }
    return words;
  }

  // ── The PDF file itself ───────────────────────────────────────────────
  const n2 = v => (Math.round(v * 100) / 100).toString();
  const bytes = s => Uint8Array.from(s, c => c.charCodeAt(0) & 255);

  function pdfText(s) {
    // Letters the built-in font has no code for (Ż, ō) lose their accent here.
    const plain = s.replace(/[^\x00-\xff]/g, c => c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
      .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
    return '(' + plain.replace(/[\\()]/g, '\\$&') + ')';
  }

  function assemble(pages) {
    const parts = [], offsets = [];
    let size = 0;
    const add = p => { const b = typeof p === 'string' ? bytes(p) : p; parts.push(b); size += b.length; };
    const obj = (id, ...body) => {
      offsets[id] = size;
      add(`${id} 0 obj\n`); body.forEach(add); add('\nendobj\n');
    };
    const kid = i => 4 + i * 3;
    add('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    obj(1, '<</Type/Catalog/Pages 2 0 R>>');
    obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((p, i) => kid(i) + ' 0 R').join(' ')}]>>`);
    obj(3, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
    pages.forEach((p, i) => {
      const id = kid(i);
      const text = p.words.filter(w => w.text).map(w =>
        `/F1 ${n2(w.size * PT)} Tf 1 0 0 1 ${n2(w.x * PT)} ${n2(792 - w.y * PT)} Tm ${pdfText(w.text)} Tj`).join('\n');
      const content = `q 612 0 0 792 0 0 cm /Im Do Q\nBT 3 Tr\n${text}\nET`;
      obj(id, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${id + 1} 0 R` +
              `/Resources<</Font<</F1 3 0 R>>/XObject<</Im ${id + 2} 0 R>>>>>>`);
      obj(id + 1, `<</Length ${content.length}>>stream\n`, content, '\nendstream');
      obj(id + 2, `<</Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}/ColorSpace/DeviceRGB` +
                  `/BitsPerComponent 8/Filter/DCTDecode/Length ${p.jpeg.length}>>stream\n`, p.jpeg, '\nendstream');
    });
    const xref = size;
    add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
        offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
        `trailer<</Size ${offsets.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  // menu: { subtitle, date, logo, groups: [{ category, drinks: [{ name, ingredients }] }] }
  async function build(menu) {
    const [logo] = await Promise.all([
      loadLogo(menu.logo),
      document.fonts ? document.fonts.load(STYLE.title.font, 'Terrible Tavern').catch(() => {}) : null
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(8.5 * DPI);
    canvas.height = 11 * DPI;
    const ctx = canvas.getContext('2d');
    const plan = layout(ctx, menu);
    const pages = plan.map((items, i) => {
      const words = drawPage(ctx, menu, items, i === 0, i === plan.length - 1, logo);
      const jpeg = bytes(atob(canvas.toDataURL('image/jpeg', 0.92).split(',')[1]));
      return { words, jpeg, w: canvas.width, h: canvas.height };
    });
    canvas.width = canvas.height = 0;     // iPhones are slow to give this memory back
    return assemble(pages);
  }

  return { build };
})();
