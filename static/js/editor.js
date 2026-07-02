/* ihatedocumentation - diyagram editörü (bağımsız, saf JS) */
(function () {
  "use strict";

  const SVGNS = "http://www.w3.org/2000/svg";
  const canvasEl = document.getElementById("canvas");
  const outerEl = document.getElementById("canvasOuter");
  const svg = document.getElementById("edges");
  const nameInput = document.getElementById("analysisName");

  // denetçi paneli öğeleri
  const insp = {
    empty: document.getElementById("inspEmpty"),
    node: document.getElementById("inspNode"),
    edge: document.getElementById("inspEdge"),
    type: document.getElementById("inspType"),
    title: document.getElementById("inspTitle"),
    detail: document.getElementById("inspDetail"),
    shotZone: document.getElementById("inspShotZone"),
    label: document.getElementById("inspLabel"),
  };

  let state = { id: window.__ANALYSIS_ID__ || null, name: "", description: "", nodes: [], edges: [] };
  let selectedNodeId = null;
  let selectedEdgeId = null;
  let dirty = false;
  const nodeEls = {}; // id -> DOM element

  const DEFAULT_TEXT = {
    start: "Başlangıç", process: "İşlem adımı", decision: "Karar?",
    io: "Girdi / Çıktı", end: "Bitiş",
  };

  const uid = (p) => p + Math.random().toString(36).slice(2, 9);
  const byId = () => Object.fromEntries(state.nodes.map((n) => [n.id, n]));
  const markDirty = () => { dirty = true; };

  /* ---------- yardımcı: toast ---------- */
  function toast(msg, type) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.className = "toast show " + (type || "");
    clearTimeout(t._to);
    t._to = setTimeout(() => (t.className = "toast"), 2800);
  }

  /* ---------- koordinat & geometri ---------- */
  function canvasCoords(e) {
    const r = canvasEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function nodeBox(node) {
    const el = nodeEls[node.id];
    const w = el.offsetWidth, h = el.offsetHeight;
    return { x: node.x + w / 2, y: node.y + h / 2, w, h };
  }
  // 'from' dikdörtgeninin kenarında, 'to' yönüne bakan nokta (geçici ok için)
  function borderPoint(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    if (dx === 0 && dy === 0) return { x: from.x, y: from.y };
    const hw = from.w / 2, hh = from.h / 2;
    const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
    return { x: from.x + dx * scale, y: from.y + dy * scale };
  }
  // Hedefin konumuna göre en uygun kenarı (üst/alt/sol/sağ) seç.
  // Dikey akış (piramit) önceliklidir: |dy| >= |dx| ise üst/alt kullanılır.
  function anchor(box, other, off) {
    const dx = other.x - box.x, dy = other.y - box.y;
    off = off || 0;
    if (Math.abs(dy) >= Math.abs(dx)) {
      if (dy >= 0) return { x: box.x + off, y: box.y + box.h / 2, nx: 0, ny: 1 };   // alt
      return { x: box.x + off, y: box.y - box.h / 2, nx: 0, ny: -1 };               // üst
    }
    if (dx >= 0) return { x: box.x + box.w / 2, y: box.y + off, nx: 1, ny: 0 };     // sağ
    return { x: box.x - box.w / 2, y: box.y + off, nx: -1, ny: 0 };                  // sol
  }
  // İki uç arasında, kenar normali yönünde uzayan yumuşak bir bezier eğrisi
  function bezierD(p1, p2) {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const ext = Math.min(120, Math.max(35, dist * 0.35));
    const c1 = { x: p1.x + p1.nx * ext, y: p1.y + p1.ny * ext };
    const c2 = { x: p2.x + p2.nx * ext, y: p2.y + p2.ny * ext };
    return {
      d: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
      // bezier orta noktası: (p1 + 3c1 + 3c2 + p2) / 8
      mid: {
        x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8,
        y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8,
      },
    };
  }
  function mkPath(d, cls) {
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", d);
    p.setAttribute("class", cls);
    return p;
  }
  // Aynı düğüm çifti arasındaki okları grupla; her birine ayrışma ofseti ver.
  // Gidiş/dönüş okları böylece üst üste binmez, yan yana iki ayrı hat olur.
  function edgeOffsets() {
    const groups = {};
    for (const e of state.edges) {
      const key = e.from < e.to ? e.from + "|" + e.to : e.to + "|" + e.from;
      (groups[key] = groups[key] || []).push(e);
    }
    const off = {};
    const SPACING = 22;
    for (const key in groups) {
      const g = groups[key];
      g.forEach((e, i) => {
        // Ofset her iki uçta da aynı kenar eksenine uygulandığı için
        // gruptaki her ok farklı bir paralel hatta oturur.
        off[e.id] = (i - (g.length - 1) / 2) * SPACING;
      });
    }
    return off;
  }

  /* ---------- düğüm ---------- */
  function addNode(type, x, y, text) {
    const node = { id: uid("n"), type, text: text != null ? text : DEFAULT_TEXT[type] || "Adım", x, y };
    state.nodes.push(node);
    renderNode(node);
    selectNode(node.id);
    markDirty();
    return node;
  }

  // Düğüm tipine göre çıkış tutamaçları:
  //  - karar: iki dal tutamacı (E=Evet yeşil, H=Hayır kırmızı)
  //  - diğerleri: tek çıkış tutamacı
  // Not: tutamaç sadece bağlantıyı BAŞLATIR; okun hangi kenardan çıkacağı
  // düğümlerin konumuna göre otomatik seçilir (piramit veya yatay akış fark etmez).
  function handlesHTML(type) {
    if (type === "decision") {
      return '<span class="handle branch yes" data-branch="yes" title="Evet dalını bağla">E</span>' +
             '<span class="handle branch no" data-branch="no" title="Hayır dalını bağla">H</span>';
    }
    if (type === "end") return ""; // bitişten çıkış olmaz
    return '<span class="handle out" title="Sonraki adıma bağla">→</span>';
  }

  function refreshHandles(node) {
    const el = nodeEls[node.id];
    if (!el) return;
    el.querySelectorAll(".handle").forEach((h) => h.remove());
    el.insertAdjacentHTML("beforeend", handlesHTML(node.type));
  }

  function renderNode(node) {
    const el = document.createElement("div");
    el.className = "node " + node.type;
    el.style.left = node.x + "px";
    el.style.top = node.y + "px";
    el.dataset.id = node.id;
    el.innerHTML =
      '<button class="node-del" title="Sil">×</button>' +
      '<div class="txt"></div>' +
      '<span class="cam" title="Ekran görüntüsü ekli">📷</span>' +
      handlesHTML(node.type);
    el.querySelector(".txt").textContent = node.text;
    el.querySelector(".cam").style.display = node.image ? "block" : "none";
    canvasEl.appendChild(el);
    nodeEls[node.id] = el;
    attachNodeEvents(el, node);
  }

  function updateNodeVisual(node) {
    const el = nodeEls[node.id];
    if (!el) return;
    el.className = "node " + node.type + (node.id === selectedNodeId ? " selected" : "");
    el.querySelector(".txt").textContent = node.text;
    el.querySelector(".cam").style.display = node.image ? "block" : "none";
    refreshHandles(node); // tip değişince tutamaçlar da değişsin
  }

  function attachNodeEvents(el, node) {
    el.addEventListener("mousedown", (e) => {
      if (e.target.classList.contains("handle")) {
        e.stopPropagation();
        startConnect(node, e, e.target.dataset.branch || null);
        return;
      }
      if (e.target.classList.contains("node-del")) return;
      if (el.querySelector(".txt").getAttribute("contenteditable") === "true") return;
      selectNode(node.id);
      startDrag(node, e);
    });
    el.querySelector(".node-del").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteNode(node.id);
    });
    el.addEventListener("dblclick", (e) => {
      if (e.target.classList.contains("handle")) return;
      startEditText(el, node);
    });
  }

  function startDrag(node, e) {
    const s = canvasCoords(e);
    const offX = s.x - node.x, offY = s.y - node.y;
    function move(ev) {
      const c = canvasCoords(ev);
      node.x = Math.max(0, c.x - offX);
      node.y = Math.max(0, c.y - offY);
      const el = nodeEls[node.id];
      el.style.left = node.x + "px";
      el.style.top = node.y + "px";
      renderEdges();
    }
    function up() {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      markDirty();
    }
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    e.preventDefault();
  }

  function startEditText(el, node) {
    const txt = el.querySelector(".txt");
    txt.setAttribute("contenteditable", "true");
    txt.focus();
    const range = document.createRange();
    range.selectNodeContents(txt);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    function finish() {
      txt.removeAttribute("contenteditable");
      node.text = (txt.textContent || "").trim() || DEFAULT_TEXT[node.type] || "Adım";
      txt.textContent = node.text;
      txt.removeEventListener("blur", finish);
      txt.removeEventListener("keydown", key);
      renderEdges();
      markDirty();
    }
    function key(ev) {
      if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); txt.blur(); }
      if (ev.key === "Escape") { txt.blur(); }
    }
    txt.addEventListener("blur", finish);
    txt.addEventListener("keydown", key);
  }

  function deleteNode(id) {
    state.nodes = state.nodes.filter((n) => n.id !== id);
    state.edges = state.edges.filter((e) => e.from !== id && e.to !== id);
    if (nodeEls[id]) { nodeEls[id].remove(); delete nodeEls[id]; }
    if (selectedNodeId === id) selectedNodeId = null;
    renderEdges();
    refreshInspector();
    markDirty();
  }

  /* ---------- bağlantı kurma ---------- */
  function startConnect(sourceNode, e, branch) {
    const temp = document.createElementNS(SVGNS, "path");
    temp.setAttribute("class", "temp-edge");
    temp.setAttribute("stroke", branch === "no" ? "#dc2626" : branch === "yes" ? "#1f9d55" : "#4f46e5");
    temp.setAttribute("stroke-width", "2");
    temp.setAttribute("fill", "none");
    temp.setAttribute("stroke-dasharray", "5 4");
    temp.setAttribute("marker-end", "url(#arrow)");
    svg.appendChild(temp);

    let hoverEl = null;
    function move(ev) {
      const c = canvasCoords(ev);
      const a = nodeBox(sourceNode);
      const start = borderPoint(a, c);
      temp.setAttribute("d",
        `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`);
      const target = ev.target.closest ? ev.target.closest(".node") : null;
      if (hoverEl && hoverEl !== target) hoverEl.classList.remove("connecting-target");
      if (target && target.dataset.id !== sourceNode.id) {
        target.classList.add("connecting-target");
        hoverEl = target;
      } else hoverEl = null;
    }
    function up(ev) {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      svg.removeChild(temp);
      if (hoverEl) hoverEl.classList.remove("connecting-target");
      const target = ev.target.closest ? ev.target.closest(".node") : null;
      if (target && target.dataset.id !== sourceNode.id) {
        addEdge(sourceNode.id, target.dataset.id, branch);
      }
    }
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    e.preventDefault();
  }

  /*
   * Çıkış kuralları:
   *  - Karar düğümü: en fazla 2 çıkış (Evet/Hayır). E veya H tutamacından
   *    bağlanınca etiket otomatik atanır; aynı dal tekrar bağlanırsa hedefi güncellenir.
   *  - Diğer düğümler: tek çıkış. Yeni bağlantı, mevcut çıkışın yerine geçer.
   *  - Bitiş düğümünden çıkış olmaz (tutamacı yok).
   *  - Gelen bağlantı sayısı serbesttir.
   */
  function addEdge(from, to, branch) {
    const fromNode = byId()[from];
    if (!fromNode || from === to) return;

    if (state.edges.some((e) => e.from === from && e.to === to)) {
      toast("Bu bağlantı zaten var");
      return;
    }

    if (fromNode.type === "decision") {
      const label = branch === "yes" ? "Evet" : branch === "no" ? "Hayır" : "";
      const outs = state.edges.filter((e) => e.from === from);
      // aynı dal (aynı etiket) zaten bağlıysa hedefini değiştir
      const same = label ? outs.find((e) => e.label === label) : null;
      if (same) {
        same.to = to;
        renderEdges();
        selectEdge(same.id);
        toast("'" + label + "' dalı yeni hedefe bağlandı", "success");
        markDirty();
        return;
      }
      if (outs.length >= 2) {
        toast("Karar düğümünden en fazla 2 dal çıkabilir", "error");
        return;
      }
      const edge = { id: uid("e"), from, to, label };
      state.edges.push(edge);
      renderEdges();
      selectEdge(edge.id);
      markDirty();
      return;
    }

    // karar olmayan düğüm: tek çıkış — varsa yenisiyle değiştir
    const existing = state.edges.find((e) => e.from === from);
    if (existing) {
      existing.to = to;
      existing.label = "";
      renderEdges();
      selectEdge(existing.id);
      toast("Çıkış bağlantısı yeni hedefe taşındı", "success");
      markDirty();
      return;
    }
    const edge = { id: uid("e"), from, to, label: "" };
    state.edges.push(edge);
    renderEdges();
    selectEdge(edge.id);
    markDirty();
  }

  function deleteEdge(id) {
    state.edges = state.edges.filter((e) => e.id !== id);
    if (selectedEdgeId === id) selectedEdgeId = null;
    renderEdges();
    refreshInspector();
    markDirty();
  }

  function focusEdgeLabel(edgeId) {
    selectEdge(edgeId);
    setTimeout(() => { insp.label.focus(); insp.label.select(); }, 30);
  }

  /* ---------- kenarları çiz ---------- */
  function renderEdges() {
    svg.querySelectorAll("path.edge, path.hit").forEach((p) => p.remove());
    canvasEl.querySelectorAll(".edge-label").forEach((l) => l.remove());

    const nodes = byId();
    const offs = edgeOffsets();

    for (const edge of state.edges) {
      const f = nodes[edge.from], t = nodes[edge.to];
      if (!f || !t || !nodeEls[f.id] || !nodeEls[t.id]) continue;
      const fb = nodeBox(f), tb = nodeBox(t);
      const off = offs[edge.id] || 0;
      const p1 = anchor(fb, tb, off);
      const p2 = anchor(tb, fb, off);
      const bz = bezierD(p1, p2);

      // geri dönüş (döngü) oku mu? hedef, kaynaktan yukarıdaysa döngü say
      const isBack = tb.y < fb.y - 10;

      const hit = mkPath(bz.d, "hit");
      hit.setAttribute("stroke", "transparent");
      hit.setAttribute("stroke-width", "16");
      hit.setAttribute("fill", "none");

      const vis = mkPath(bz.d, "edge");
      const sel = edge.id === selectedEdgeId;
      vis.setAttribute("stroke", sel ? "#4f46e5" : (isBack ? "#b45309" : "#64748b"));
      vis.setAttribute("stroke-width", sel ? "3" : "2");
      if (isBack) vis.setAttribute("stroke-dasharray", "7 4");
      vis.setAttribute("fill", "none");
      vis.setAttribute("marker-end", "url(#arrow)");

      svg.appendChild(hit);
      svg.appendChild(vis);
      hit.addEventListener("click", (e) => { e.stopPropagation(); selectEdge(edge.id); });
      hit.addEventListener("dblclick", (e) => { e.stopPropagation(); focusEdgeLabel(edge.id); });

      if (edge.label) {
        const lbl = document.createElement("div");
        lbl.className = "edge-label" + (isBack ? " back" : "");
        lbl.style.left = bz.mid.x + "px";
        lbl.style.top = bz.mid.y + "px";
        lbl.textContent = edge.label;
        lbl.addEventListener("click", (e) => { e.stopPropagation(); focusEdgeLabel(edge.id); });
        canvasEl.appendChild(lbl);
      }
    }
  }

  /* ---------- seçim ---------- */
  function selectNode(id) {
    selectedNodeId = id; selectedEdgeId = null;
    document.querySelectorAll(".node").forEach((n) =>
      n.classList.toggle("selected", n.dataset.id === id));
    renderEdges();
    refreshInspector();
  }
  function selectEdge(id) {
    selectedEdgeId = id; selectedNodeId = null;
    document.querySelectorAll(".node").forEach((n) => n.classList.remove("selected"));
    renderEdges();
    refreshInspector();
  }
  function clearSelection() {
    selectedNodeId = null; selectedEdgeId = null;
    document.querySelectorAll(".node").forEach((n) => n.classList.remove("selected"));
    renderEdges();
    refreshInspector();
  }

  /* ---------- denetçi paneli ---------- */
  function refreshInspector() {
    const nodes = byId();
    if (selectedNodeId && nodes[selectedNodeId]) {
      const n = nodes[selectedNodeId];
      insp.empty.style.display = "none";
      insp.node.style.display = "block";
      insp.edge.style.display = "none";
      insp.type.value = n.type;
      insp.title.value = n.text;
      insp.detail.value = n.detail || "";
      renderShotZone(n);
    } else if (selectedEdgeId) {
      const e = state.edges.find((x) => x.id === selectedEdgeId);
      insp.empty.style.display = "none";
      insp.node.style.display = "none";
      insp.edge.style.display = "block";
      insp.label.value = e ? (e.label || "") : "";
    } else {
      insp.empty.style.display = "block";
      insp.node.style.display = "none";
      insp.edge.style.display = "none";
    }
  }

  function renderShotZone(node) {
    const z = insp.shotZone;
    if (node.image) {
      z.innerHTML =
        '<img class="shot-preview" src="' + node.image + '" alt="ekran görüntüsü">' +
        '<div class="shot-actions">' +
        '<button class="btn tiny" id="shotReplace">Değiştir (Ctrl+V)</button>' +
        '<button class="btn tiny btn-danger" id="shotRemove">Kaldır</button></div>';
      z.querySelector("#shotRemove").addEventListener("click", () => {
        node.image = "";
        updateNodeVisual(node);
        renderShotZone(node);
        markDirty();
      });
      z.querySelector("#shotReplace").addEventListener("click", () => insp.shotZone.focus());
    } else {
      z.innerHTML = '<div class="shot-hint">Bu düğüm seçiliyken <b>Ctrl + V</b> ile ekran görüntüsü yapıştır.</div>';
    }
  }

  /* ---------- ekran görüntüsü yapıştırma ---------- */
  function resizeImage(dataUrl, maxW, maxH, cb) {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width, maxH / img.height);
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      cb(c.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = () => cb(dataUrl);
    img.src = dataUrl;
  }

  document.addEventListener("paste", (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const it of items) {
      if (it.type && it.type.indexOf("image") === 0) {
        const file = it.getAsFile();
        if (!file) continue;
        if (!selectedNodeId) { toast("Önce bir düğüm seçin, sonra Ctrl+V yapın", "error"); return; }
        const node = byId()[selectedNodeId];
        if (!node) return;
        const reader = new FileReader();
        reader.onload = () => resizeImage(reader.result, 1400, 1000, (small) => {
          node.image = small;
          updateNodeVisual(node);
          renderShotZone(node);
          markDirty();
          toast("Ekran görüntüsü eklendi", "success");
        });
        reader.readAsDataURL(file);
        e.preventDefault();
        return;
      }
    }
  });

  /* ---------- denetçi alan olayları ---------- */
  insp.type.addEventListener("change", () => {
    const n = byId()[selectedNodeId];
    if (!n) return;
    n.type = insp.type.value;
    if (!n.text || n.text === DEFAULT_TEXT.start || Object.values(DEFAULT_TEXT).includes(n.text)) {
      // varsayılan metinse yeni türün varsayılanına çevir
      n.text = DEFAULT_TEXT[n.type] || n.text;
      insp.title.value = n.text;
    }
    // çıkış kurallarını yeni tipe uygula
    const outs = state.edges.filter((e) => e.from === n.id);
    if (n.type === "end" && outs.length) {
      state.edges = state.edges.filter((e) => e.from !== n.id);
      toast("Bitiş düğümünün çıkışları kaldırıldı");
    } else if (n.type !== "decision" && outs.length > 1) {
      const keep = outs[0].id;
      state.edges = state.edges.filter((e) => e.from !== n.id || e.id === keep);
      toast("Tek çıkış kuralı: fazladan bağlantılar kaldırıldı");
    }
    updateNodeVisual(n);
    renderEdges();
    markDirty();
  });
  insp.title.addEventListener("input", () => {
    const n = byId()[selectedNodeId];
    if (!n) return;
    n.text = insp.title.value;
    updateNodeVisual(n);
    renderEdges();
    markDirty();
  });
  insp.detail.addEventListener("input", () => {
    const n = byId()[selectedNodeId];
    if (!n) return;
    n.detail = insp.detail.value;
    markDirty();
  });
  insp.label.addEventListener("input", () => {
    const e = state.edges.find((x) => x.id === selectedEdgeId);
    if (!e) return;
    e.label = insp.label.value;
    renderEdges();
    markDirty();
  });
  document.querySelectorAll(".quick-labels .btn").forEach((b) => {
    b.addEventListener("click", () => {
      const e = state.edges.find((x) => x.id === selectedEdgeId);
      if (!e) return;
      e.label = b.dataset.lbl;
      insp.label.value = e.label;
      renderEdges();
      markDirty();
    });
  });
  document.getElementById("inspDelNode").addEventListener("click", () => {
    if (selectedNodeId) deleteNode(selectedNodeId);
  });
  document.getElementById("inspDelEdge").addEventListener("click", () => {
    if (selectedEdgeId) deleteEdge(selectedEdgeId);
  });

  /* ---------- kaydet / yükle / PDF ---------- */
  async function save(silent) {
    state.name = nameInput.value.trim() || "İsimsiz analiz";
    try {
      const res = await fetch("/api/analyses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
      });
      if (!res.ok) throw new Error();
      const d = await res.json();
      state.id = d.id;
      state.created_at = d.created_at;
      dirty = false;
      history.replaceState(null, "", "/editor/" + d.id);
      if (!silent) toast("Kaydedildi", "success");
      return true;
    } catch {
      toast("Kaydedilemedi", "error");
      return false;
    }
  }

  async function generatePdf() {
    state.name = nameInput.value.trim() || "surec-analizi";
    try {
      const res = await fetch("/api/generate-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "PDF oluşturulamadı" }));
        toast(err.error || "PDF oluşturulamadı", "error");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = (state.name || "analiz") + ".pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast("PDF oluşturuldu", "success");
    } catch {
      toast("Sunucuya ulaşılamadı", "error");
    }
  }

  async function loadExisting(id) {
    try {
      const res = await fetch("/api/analyses/" + id);
      if (!res.ok) throw new Error();
      const d = await res.json();
      state = {
        id: d.id, name: d.name || "", description: d.description || "",
        nodes: d.nodes || [], edges: d.edges || [], created_at: d.created_at,
      };
      nameInput.value = d.name || "";
      for (const n of state.nodes) renderNode(n);
      renderEdges();
      dirty = false;
      // görünümü diyagramın tamamını kapsayacak şekilde kaydır
      if (state.nodes.length) {
        const minX = Math.min(...state.nodes.map((n) => n.x));
        const minY = Math.min(...state.nodes.map((n) => n.y));
        outerEl.scrollLeft = Math.max(0, minX - 60);
        outerEl.scrollTop = Math.max(0, minY - 60);
      }
    } catch {
      toast("Analiz yüklenemedi", "error");
    }
  }

  /* ---------- olaylar ---------- */
  document.querySelectorAll(".pal-item").forEach((item, i) => {
    item.addEventListener("click", () => {
      const type = item.dataset.type;
      const jitter = (state.nodes.length % 5) * 22;
      const x = outerEl.scrollLeft + outerEl.clientWidth / 2 - 70 + jitter;
      const y = outerEl.scrollTop + outerEl.clientHeight / 2 - 24 + jitter;
      addNode(type, Math.round(x), Math.round(y));
    });
  });

  outerEl.addEventListener("mousedown", (e) => {
    if (e.target === canvasEl || e.target === svg || e.target === outerEl) clearSelection();
  });

  document.addEventListener("keydown", (e) => {
    const ae = document.activeElement;
    if (ae && (ae.isContentEditable || ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (selectedNodeId) { e.preventDefault(); deleteNode(selectedNodeId); }
      else if (selectedEdgeId) { e.preventDefault(); deleteEdge(selectedEdgeId); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
  });

  document.getElementById("btnSave").addEventListener("click", () => save());
  document.getElementById("btnPdf").addEventListener("click", generatePdf);
  nameInput.addEventListener("input", markDirty);

  window.addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ---------- başlangıç ---------- */
  if (window.__ANALYSIS_ID__) {
    loadExisting(window.__ANALYSIS_ID__);
  } else {
    // yeni analiz: görünür bir yere bir Başlangıç düğümü koy
    requestAnimationFrame(() => {
      const x = outerEl.scrollLeft + 80;
      const y = outerEl.scrollTop + 80;
      addNode("start", x, y);
      dirty = false;
      clearSelection();
    });
  }
})();
