/* wiki-end intro, draft C.
   1. The story stage: a demo PDF page breaks into five wiki pages, the pages link up,
      then Claude reaches in over MCP and writes a new page.
      The SVG is built in its FINISHED state. GSAP only animates towards it, so with no
      script, no GSAP, reduced motion or a small screen the visitor sees the end result.
   2. Copy buttons on the install commands.
   3. The top bar gets a hairline once the page scrolls. */
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";

  // words the script writes into the page, by <html lang>
  var STRINGS = {
    en: {
      file: "hive-notes.pdf", kicker: "Page 3 of 12", title: "Spring inspection, week 14",
      terms: ["south hive", "queen", "brood", "varroa", "spring flow"],
      claude: "Claude", via: "over MCP", call: "search: mites",
      page: "Treatment plan", by: "written by Claude",
      copy: "Copy", copied: "Copied", copyFail: "Select and copy"
    },
    de: {
      file: "bienen-notizen.pdf", kicker: "Seite 3 von 12", title: "Frühjahrsdurchsicht, Woche 14",
      terms: ["Südvolk", "Königin", "Brut", "Varroa", "Frühtracht"],
      claude: "Claude", via: "über MCP", call: "Suche: Milben",
      page: "Behandlungsplan", by: "von Claude geschrieben",
      copy: "Kopieren", copied: "Kopiert", copyFail: "Bitte markieren"
    }
  };
  var T = STRINGS[(document.documentElement.lang || "en").slice(0, 2)] || STRINGS.en;

  function el(name, attrs, parent) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  /* ---------- 1. stage ---------- */
  var PAGE = { x: 130, y: 34, w: 340, h: 440, cx: 300, cy: 254 };
  var ROW0 = 152, ROWH = 27, LEFT = PAGE.x + 26, RIGHT = PAGE.x + PAGE.w - 26;

  // demo terms: where they sit in the document, where they end up in the graph
  var TERMS = [
    { id: "sh", label: T.terms[0], row: 0, at: LEFT + 64, to: [118, 132] },
    { id: "qu", label: T.terms[1], row: 1, at: LEFT + 150, to: [300, 62] },
    { id: "br", label: T.terms[2], row: 2, at: LEFT + 22, to: [486, 140] },
    { id: "va", label: T.terms[3], row: 4, at: LEFT + 120, to: [140, 398] },
    { id: "fl", label: T.terms[4], row: 6, at: LEFT + 44, to: [452, 380] }
  ];
  var SRC = [300, 254];
  var CLAUDE = [570, 262];
  var NEW = [318, 494];
  var EDGES = [["src", "sh"], ["src", "qu"], ["src", "br"], ["src", "va"], ["src", "fl"], ["sh", "qu"], ["qu", "br"], ["br", "fl"], ["va", "sh"]];

  function buildStage(svg) {
    var pos = { src: SRC, claude: CLAUDE, nw: NEW };
    TERMS.forEach(function (t) { pos[t.id] = t.to; });

    var gEdges = el("g", {}, svg);
    var gNew = el("g", {}, svg);
    var gMcp = el("g", {}, svg);
    var doc = el("g", { "class": "st-doc", opacity: "0" }, svg);
    var gNodes = el("g", {}, svg);

    // edges between graph positions
    var edges = EDGES.map(function (e) {
      var a = pos[e[0]], b = pos[e[1]];
      var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      var bend = e[0] === "src" ? 0 : 18;
      return el("path", { "class": "st-edge", d: "M" + a + " Q" + (mx + bend) + "," + (my - bend) + " " + b }, gEdges);
    });

    // the source file node
    var src = el("g", { "class": "st-src", transform: "translate(" + SRC + ")" }, gNodes);
    var srcText = el("text", { "text-anchor": "middle", y: 4 }, src);
    srcText.textContent = T.file;
    var sw = (srcText.getComputedTextLength() || 100) + 24;
    src.insertBefore(el("rect", { x: -sw / 2, y: -15, width: sw, height: 30, rx: 4 }), srcText);

    // the document page
    el("rect", { "class": "st-paper-shadow", x: PAGE.x + 6, y: PAGE.y + 10, width: PAGE.w - 6, height: PAGE.h, rx: 4 }, doc);
    el("rect", { "class": "st-paper", x: PAGE.x, y: PAGE.y, width: PAGE.w, height: PAGE.h, rx: 3 }, doc);
    var tab = el("text", { "class": "st-tab", x: PAGE.x, y: PAGE.y - 10 }, doc); tab.textContent = T.file;
    var kick = el("text", { "class": "st-kicker", x: LEFT, y: PAGE.y + 42 }, doc); kick.textContent = T.kicker;
    var title = el("text", { "class": "st-title", x: LEFT, y: PAGE.y + 76 }, doc); title.textContent = T.title;

    // chips (the five words that become pages)
    var chips = TERMS.map(function (t) {
      var g = el("g", { "class": "st-chip", transform: "translate(" + t.to + ")" }, gNodes);
      var r = el("rect", { y: -14, height: 28, rx: 14 }, g);
      var tx = el("text", { "text-anchor": "middle", y: 4.5 }, g);
      tx.textContent = t.label;
      var tw = tx.getComputedTextLength() || t.label.length * 7;
      var w = tw + 28;
      r.setAttribute("x", -w / 2); r.setAttribute("width", w);
      var u = el("rect", { "class": "st-u", x: -tw / 2, y: 8, width: tw, height: 2, opacity: "0" }, g);
      t.w = w; t.tw = tw;
      return { t: t, g: g, r: r, tx: tx, u: u };
    });

    // text bars of the page, with gaps where the five words sit
    var rows = 11;
    for (var i = 0; i < rows; i++) {
      var y = ROW0 + i * ROWH;
      var end = i === 6 || i === rows - 1 ? RIGHT - 120 : RIGHT;
      var cuts = TERMS.filter(function (t) { return t.row === i; }).map(function (t) {
        var cx = t.at + t.tw / 2;
        return [cx - t.tw / 2 - 7, cx + t.tw / 2 + 7];
      });
      var x = LEFT;
      cuts.concat([[end, end]]).forEach(function (c) {
        if (c[0] - x > 6) el("rect", { "class": "st-bar", x: x, y: y - 3.5, width: c[0] - x, height: 7, rx: 3.5 }, doc);
        x = c[1];
      });
    }

    // Claude, outside the wiki
    var claude = el("g", { "class": "st-claude", transform: "translate(" + CLAUDE + ")" }, gNodes);
    var c1 = el("text", { "text-anchor": "middle", y: -3 }, claude); c1.textContent = T.claude;
    var c2 = el("text", { "class": "st-sub", "text-anchor": "middle", y: 13 }, claude); c2.textContent = T.via;
    var cw = Math.max(c1.getComputedTextLength() || 50, c2.getComputedTextLength() || 60) + 28;
    claude.insertBefore(el("rect", { x: -cw / 2, y: -24, width: cw, height: 48, rx: 6 }), c1);

    // MCP line from Claude to the varroa page, and to the new page
    var va = pos.va;
    var mcp = el("path", { "class": "st-mcp", d: "M" + (CLAUDE[0] - 50) + "," + (CLAUDE[1] + 10) + " C 470,340 330,330 " + (va[0] + 40) + "," + (va[1] - 8) }, gMcp);
    var mcp2 = el("path", { "class": "st-mcp", d: "M" + (CLAUDE[0] - 20) + "," + (CLAUDE[1] + 24) + " C 560,420 470,494 " + (NEW[0] + 70) + "," + NEW[1] }, gMcp);
    var call = el("text", { "class": "st-call", x: CLAUDE[0] - 50, y: CLAUDE[1] - 36 }, gMcp); call.textContent = T.call;
    var pulse = el("circle", { "class": "st-pulse", r: 4, cx: va[0] + 40, cy: va[1] - 8, opacity: "0" }, gMcp);

    // the page Claude writes
    var nw = el("g", { "class": "st-new", transform: "translate(" + NEW + ")" }, gNew);
    var nwText = el("text", { "text-anchor": "middle", y: -1 }, nw); nwText.textContent = T.page;
    var nwSub = el("text", { "class": "st-sub", "text-anchor": "middle", y: 13 }, nw); nwSub.textContent = T.by;
    var nwW = Math.max(nwText.getComputedTextLength() || 110, 110) + 34;
    nw.insertBefore(el("rect", { x: -nwW / 2, y: -20, width: nwW, height: 42, rx: 6 }), nwText);
    var newEdges = [["va", "nw"], ["fl", "nw"]].map(function (e) {
      var a = pos[e[0]], b = pos[e[1]];
      return el("path", { "class": "st-edge st-edge--hot", d: "M" + a + " L" + b }, gEdges);
    });

    // the varroa page lights up as the one Claude read
    var vaChip = chips[3];
    vaChip.r.style.stroke = "var(--link)";

    return { svg: svg, doc: doc, src: src, chips: chips, edges: edges, claude: claude, mcp: mcp, mcp2: mcp2, call: call, pulse: pulse, nw: nw, newEdges: newEdges, vaChip: vaChip };
  }

  function animateStage(s, section) {
    var gsap = window.gsap;
    gsap.registerPlugin(window.ScrollTrigger);
    var steps = section.querySelectorAll(".step");
    var paper = getComputedStyle(document.documentElement);
    var C = {
      paper: paper.getPropertyValue("--paper").trim(),
      paperInk: paper.getPropertyValue("--paper-ink").trim(),
      chip: paper.getPropertyValue("--bg-3").trim(),
      line: paper.getPropertyValue("--line-2").trim(),
      ink: paper.getPropertyValue("--ink").trim(),
      link: paper.getPropertyValue("--link").trim()
    };

    function len(p) { var l = p.getTotalLength(); p.style.strokeDasharray = l + " " + l; return l; }

    var tl = gsap.timeline({ defaults: { ease: "none" } });

    // start state: the document, words in place
    s.chips.forEach(function (c) {
      var t = c.t, x = t.at + t.tw / 2, y = ROW0 + t.row * ROWH;
      tl.fromTo(c.g, { x: x, y: y }, { x: t.to[0], y: t.to[1], duration: 2.2, ease: "power2.inOut" }, 1.5 + t.row * 0.06);
      tl.fromTo(c.r, { fill: C.paper, stroke: "rgba(0,0,0,0)" }, { fill: C.chip, stroke: C.line, duration: 0.45 }, 0.95 + t.row * 0.05);
      tl.fromTo(c.tx, { fill: C.paperInk }, { fill: C.ink, duration: 0.45 }, 0.95 + t.row * 0.05);
      tl.fromTo(c.u, { opacity: 1 }, { opacity: 0, duration: 0.4 }, 0.95);
      tl.fromTo(c.g, { scale: 1 }, { scale: 1.08, duration: 0.5, ease: "power2.out" }, 0.9);
      tl.to(c.g, { scale: 1, duration: 0.6 }, 3.2);
    });
    tl.fromTo(s.doc, { opacity: 1, scale: 1 }, { opacity: 0, scale: 0.12, svgOrigin: PAGE.cx + " " + PAGE.cy, duration: 1.6, ease: "power2.in" }, 2.0);
    tl.fromTo(s.src, { opacity: 0 }, { opacity: 1, duration: 0.6 }, 3.2);

    s.edges.forEach(function (e, i) {
      var l = len(e);
      tl.fromTo(e, { strokeDashoffset: l, opacity: 0 }, { strokeDashoffset: 0, opacity: 1, duration: 0.9, ease: "power1.out" }, 3.7 + i * 0.16);
    });

    tl.fromTo(s.claude, { opacity: 0, x: CLAUDE[0] + 30 }, { opacity: 1, x: CLAUDE[0], duration: 0.8, ease: "power2.out" }, 5.6);
    tl.fromTo([s.mcp, s.call], { opacity: 0 }, { opacity: 1, duration: 0.5 }, 6.3);
    var mcpLen = s.mcp.getTotalLength();
    var probe = { t: 0 };
    tl.fromTo(s.pulse, { opacity: 0 }, { opacity: 1, duration: 0.15 }, 6.6);
    tl.fromTo(probe, { t: 0 }, {
      t: 1, duration: 1.0, ease: "power1.inOut",
      onUpdate: function () {
        var p = s.mcp.getPointAtLength(probe.t * mcpLen);
        s.pulse.setAttribute("cx", p.x); s.pulse.setAttribute("cy", p.y);
      }
    }, 6.6);
    tl.to(s.pulse, { opacity: 0, duration: 0.2 }, 7.6);
    tl.fromTo(s.vaChip.r, { stroke: C.line }, { stroke: C.link, duration: 0.3 }, 7.55);
    tl.fromTo(s.mcp2, { opacity: 0 }, { opacity: 1, duration: 0.5 }, 7.9);
    tl.fromTo(s.nw, { opacity: 0, scale: 0.92, svgOrigin: NEW[0] + " " + NEW[1] }, { opacity: 1, scale: 1, svgOrigin: NEW[0] + " " + NEW[1], duration: 0.7, ease: "power2.out" }, 8.1);
    s.newEdges.forEach(function (e, i) {
      var l = len(e);
      tl.fromTo(e, { strokeDashoffset: l, opacity: 0 }, { strokeDashoffset: 0, opacity: 1, duration: 0.7, ease: "power1.out" }, 8.4 + i * 0.2);
    });
    tl.to({}, { duration: 1.2 }, 9.1); // hold the finished graph

    var total = tl.duration();
    var marks = [0, 1.45 / total, 5.5 / total];
    function setStep(p) {
      var on = 0;
      for (var i = 0; i < marks.length; i++) if (p >= marks[i]) on = i;
      steps.forEach(function (st, i) { st.classList.toggle("is-on", i === on); });
    }

    section.classList.add("is-live");
    setStep(0);
    var st = window.ScrollTrigger.create({
      trigger: section,
      pin: section.querySelector(".story__pin"),
      start: "top top",
      end: "+=230%",
      scrub: 0.6,
      animation: tl,
      onUpdate: function (self) { setStep(self.progress); }
    });

    return function () {
      st.kill(); tl.progress(1).kill();
      section.classList.remove("is-live");
      steps.forEach(function (x) { x.classList.remove("is-on"); });
    };
  }

  function initStage() {
    var section = document.querySelector(".story");
    var svg = document.getElementById("stage");
    if (!section || !svg) return;
    var s;
    try { s = buildStage(svg); } catch (e) { section.classList.add("no-stage"); return; }
    if (!window.gsap || !window.ScrollTrigger) return; // finished graph, no motion
    var mm = window.gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference) and (min-width: 901px) and (min-height: 620px)", function () {
      return animateStage(s, section);
    });
  }

  /* ---------- 2. copy buttons ---------- */
  function initCopy() {
    document.querySelectorAll(".copy").forEach(function (btn) {
      var target = document.getElementById(btn.getAttribute("data-copy"));
      if (!target || !navigator.clipboard) { btn.hidden = true; return; }
      var timer;
      btn.addEventListener("click", function () {
        navigator.clipboard.writeText(target.innerText.trim()).then(function () {
          btn.textContent = T.copied;
          btn.classList.add("is-done");
          clearTimeout(timer);
          timer = setTimeout(function () { btn.textContent = T.copy; btn.classList.remove("is-done"); }, 1600);
        }, function () { btn.textContent = T.copyFail; });
      });
      btn.setAttribute("aria-live", "polite");
    });
  }

  /* ---------- 3. top bar ---------- */
  function initBar() {
    var bar = document.querySelector(".bar");
    if (!bar) return;
    var on = false;
    function check() {
      var now = window.scrollY > 8;
      if (now !== on) { on = now; bar.classList.toggle("is-scrolled", on); }
    }
    window.addEventListener("scroll", check, { passive: true });
    check();
  }

  function start() {
    initCopy();
    initBar();
    var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    var timeout = new Promise(function (r) { setTimeout(r, 1500); });
    Promise.race([ready, timeout]).then(initStage);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
