// The printed menu, made as a finished PDF rather than by printing the page.
//
// Safari cannot be trusted to break a printed web page: it decides where the
// breaks go for a page at 100% and then cuts the paper at whatever scale is in
// force, so at 98% the last drink on page 1 left its ingredients on page 2.
// Here the pages are laid out by this file. Printing the finished PDF at any
// scale shrinks whole pages.
//
// Each page is drawn at 300 dpi (that keeps Copperplate, which a website is
// not able to embed in a PDF) with the same words underneath as invisible
// text, so the PDF can still be searched and read aloud.
const TavernPDF = (() => {
  // Letter paper. One unit is 0.8pt, which is the size Safari printed at.
  const W = 765, H = 990, PT = 0.8, DPI = 300;
  const LEFT = 77, RIGHT = 688, MID = (LEFT + RIGHT) / 2, WIDE = RIGHT - LEFT;
  const FIRST = 169, TOP = 58;           // where drinks start: page 1, later pages
  const BOTTOM = 908;                    // and where they must stop
  const FOOT = 918;                      // the footer's rule, on the last page
  const LOGO = 90;                       // the size the owner wants; do not shrink it
  // The owner's rule: these come after every other section.
  const LAST = ['Spritz / Sparkling', 'Amaro / Bitter-Forward', 'Brandy / Cognac'];
  const BODY = "'Copperplate','Copperplate Gothic Light','Baskerville',serif";

  const style = (weight, size, space, family) =>
    ({ weight, size, space, family, font: `${weight} ${size}px ${family}` });
  const STYLE = {
    title: style(700, 48, 9.6, "'Cinzel',serif"),
    sub:   style(400, 13.6, 1.36, BODY),
    head:  style(700, 18.125, 5.4, BODY),   // 14.5pt, larger than a drink's name
    name:  style(700, 15.2, 1.82, BODY),
    ing:   style(400, 12.5, 0.75, BODY),
    foot:  style(400, 11.2, 0.9, BODY)
  };
  const scaled = (st, k) => style(st.weight, st.size * k, st.space * k, st.family);
  // Heights at full size: the heading box and the space under it, a line of a
  // drink's name, the space below the name, a line of ingredients, and the
  // space between drinks and between sections.
  const BOX = 48, NAME = 20, UNDER = 5, LINE = 19, DRINK_GAP = 17, SECTION_GAP = 26;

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

  // Every section, measured with its type at k times full size. A block is a
  // drink, or the heading with its first drink, and is never divided.
  function measure(ctx, groups, k) {
    const name = scaled(STYLE.name, k), ing = scaled(STYLE.ing, k);
    return groups.filter(g => g.drinks.length).map(g => {
      const blocks = g.drinks.map((d, i) => {
        const names = wrap(ctx, d.name, name, WIDE);
        const lines = wrap(ctx, d.ingredients, ing, WIDE);
        return { heading: i === 0 ? g.category : null, names, lines, k,
          height: k * ((i === 0 ? BOX : 0) + names.length * NAME + UNDER + lines.length * LINE) };
      });
      const height = blocks.reduce((sum, b) => sum + b.height, k * DRINK_GAP * (blocks.length - 1));
      return { category: g.category, blocks, height, k };
    });
  }

  // Put the sections on pages in this order. divided counts the places where a
  // section had to run on to another page.
  function place(sections) {
    const pages = [[]];
    let y = FIRST, divided = 0;
    const turn = () => { pages.push([]); y = TOP; };
    sections.forEach(s => {
      let page = pages[pages.length - 1];
      let at = page.length ? y + SECTION_GAP * s.k : y;
      if (at + s.height > BOTTOM && page.length && TOP + s.height <= BOTTOM) { turn(); at = y; }
      if (at + s.height > BOTTOM) divided++;
      s.blocks.forEach((b, i) => {
        if (i) at = y + DRINK_GAP * s.k;
        // Still too low? Only a section longer than a page gets here.
        if (at + b.height > BOTTOM && pages[pages.length - 1].length) { turn(); at = y; if (i) divided++; }
        pages[pages.length - 1].push({ block: b, y: at });
        y = at + b.height;
      });
    });
    return { pages, divided };
  }

  function* orders(list) {                // the order given comes first
    if (list.length < 2) { yield list; return; }
    for (let i = 0; i < list.length; i++)
      for (const rest of orders(list.filter((x, j) => j !== i))) yield [list[i], ...rest];
  }

  // Try every order that keeps LAST after the rest. The best divides nothing
  // and uses the fewest pages; on a tie, the usual order of sections wins.
  function arrange(sections) {
    const front = sections.filter(s => !LAST.includes(s.category));
    const back = sections.filter(s => LAST.includes(s.category));
    let best = null;
    for (const f of orders(front)) for (const b of orders(back)) {
      const p = place(f.concat(b));
      if (!best || p.divided < best.divided ||
          (p.divided === best.divided && p.pages.length < best.pages.length)) best = p;
    }
    return best;
  }

  // A section a little too long for its page gets slightly smaller type before
  // it is ever divided. One too long even for that runs on, between drinks, at
  // the largest size that divides the fewest.
  function layout(ctx, menu) {
    let best = null;
    for (const k of [1, 0.95, 0.9, 0.85, 0.8]) {
      const plan = arrange(measure(ctx, menu.groups, k));
      if (!plan.divided) return plan.pages;
      if (!best || plan.divided < best.divided) best = plan;
    }
    return best.pages;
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
      // The logo and the letters keep their size; the space between the
      // letters gives way until the title fits beside the logo.
      const room = WIDE - LOGO - 12, name = 'Terrible Tavern', t = STYLE.title;
      const bare = width(ctx, name, style(t.weight, t.size, 0, t.family));
      const space = Math.max(0, Math.min(t.space, (room - bare) / (name.length - 1)));
      put(name, style(t.weight, t.size, space, t.family), LEFT, 97);
      put(wrap(ctx, menu.subtitle, STYLE.sub, room)[0] || '', STYLE.sub, LEFT, 128);
      if (logo) {
        const s = Math.min(LOGO / logo.width, LOGO / logo.height);
        ctx.drawImage(logo, RIGHT - logo.width * s, 95 - logo.height * s / 2,
                      logo.width * s, logo.height * s);
      }
      ctx.fillRect(LEFT, 147, WIDE, 2);
    }

    items.forEach(({ block, y }) => {
      const k = block.k;
      if (block.heading) {
        ctx.lineWidth = 1.5;
        ctx.strokeRect(LEFT + 0.75, y + 0.75, WIDE - 1.5, 30.5 * k);
        put(block.heading, scaled(STYLE.head, k), MID, y + 22.3 * k, 'center');
        y += BOX * k;
      }
      block.names.forEach(t => { put(t, scaled(STYLE.name, k), MID, y + 14 * k, 'center'); y += NAME * k; });
      y += UNDER * k;
      block.lines.forEach(t => { put(t, scaled(STYLE.ing, k), MID, y + 13 * k, 'center'); y += LINE * k; });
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
