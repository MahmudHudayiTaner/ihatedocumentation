"""
pdf_generator.py
-----------------
Bir diyagramı (node + edge yapısı) ekran görüntüsü DEĞİL, adım adım
gerçek bir süreç analiz dokumanina cevirir.

Mantik:
  1. Diyagram dogrulanir (tek bitis, en az bir baslangic).
  2. Grafik baslangic(lar)dan itibaren gezilerek her node'a bir "adim numarasi" atanir.
  3. Her adim; tipine gore metne cevrilir (baslangic / islem / karar / bitis).
  4. Karar node'lari dallanmayi "Eğer <etiket> ise -> Adim X" seklinde yazar.
  5. Sonuc reportlab ile temiz bir PDF olarak uretilir.
"""

import os
import io
import base64
from datetime import datetime

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.utils import ImageReader
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    HRFlowable, KeepTogether, Image,
)
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

# ---------------------------------------------------------------------------
# Font kaydi (Turkce karakterler icin DejaVu)
# ---------------------------------------------------------------------------
_FONT_DIR = os.path.join(os.path.dirname(__file__), "assets", "fonts")
_FONT_REGISTERED = False


def _register_fonts():
    global _FONT_REGISTERED
    if _FONT_REGISTERED:
        return
    regular = os.path.join(_FONT_DIR, "DejaVuSans.ttf")
    bold = os.path.join(_FONT_DIR, "DejaVuSans-Bold.ttf")
    if os.path.exists(regular):
        pdfmetrics.registerFont(TTFont("DejaVu", regular))
    if os.path.exists(bold):
        pdfmetrics.registerFont(TTFont("DejaVu-Bold", bold))
    _FONT_REGISTERED = True


# Node tipleri icin gorsel/metinsel meta bilgi
TYPE_META = {
    "start":    {"label": "BAŞLANGIÇ", "color": colors.HexColor("#1f9d55")},
    "process":  {"label": "İŞLEM",     "color": colors.HexColor("#2563eb")},
    "decision": {"label": "KARAR",     "color": colors.HexColor("#d97706")},
    "end":      {"label": "BİTİŞ",     "color": colors.HexColor("#dc2626")},
    "io":       {"label": "GİRDİ/ÇIKTI", "color": colors.HexColor("#7c3aed")},
}


class DiagramError(Exception):
    """Diyagram gecerli degilse firlatilir."""
    pass


# ---------------------------------------------------------------------------
# Grafik analizi
# ---------------------------------------------------------------------------
def _index(nodes, edges):
    node_by_id = {n["id"]: n for n in nodes}
    out_edges = {n["id"]: [] for n in nodes}
    in_count = {n["id"]: 0 for n in nodes}
    for e in edges:
        if e["from"] in out_edges and e["to"] in node_by_id:
            out_edges[e["from"]].append(e)
            in_count[e["to"]] += 1
    return node_by_id, out_edges, in_count


def _validate(nodes, edges):
    if not nodes:
        raise DiagramError("Diyagram boş. Önce en az bir düğüm ekleyin.")

    starts = [n for n in nodes if n.get("type") == "start"]
    ends = [n for n in nodes if n.get("type") == "end"]

    if len(starts) < 1:
        raise DiagramError("Diyagramda en az bir 'Başlangıç' düğümü olmalı.")
    if len(ends) == 0:
        raise DiagramError("Diyagramda bir 'Bitiş' düğümü olmalı.")
    if len(ends) > 1:
        raise DiagramError(
            "Bitiş düğümü tek olmalı. Şu an %d adet 'Bitiş' düğümü var." % len(ends)
        )
    return starts, ends


def _order_steps(nodes, edges):
    """
    Baslangic(lar)dan itibaren DFS ile gezerek her node'a stabil bir
    adim numarasi atar. Ilk ulasilan node once numaralanir; bu da
    dokumanin akici okunmasini saglar.
    """
    node_by_id, out_edges, in_count = _index(nodes, edges)
    starts, ends = _validate(nodes, edges)

    order = []            # sirali node id listesi
    seen = set()

    def visit(node_id):
        stack = [node_id]
        while stack:
            nid = stack.pop()
            if nid in seen:
                continue
            seen.add(nid)
            order.append(nid)
            # Cikislari cizim sirasina gore stabil gez (etikete/hedef y konumuna gore)
            children = out_edges.get(nid, [])
            # ters ekliyoruz cunku stack LIFO; boylece ilk edge ilk islenir
            for e in reversed(children):
                if e["to"] not in seen:
                    stack.append(e["to"])

    for s in starts:
        visit(s["id"])

    # Tek olan Bitis dugumu her zaman en son adim olsun (okuma akisi icin)
    if ends:
        end_id = ends[0]["id"]
        if end_id in order:
            order.remove(end_id)
            order.append(end_id)

    # Baslangictan ulasilamayan node'lar (kopuk parcalar)
    unreachable = [n["id"] for n in nodes if n["id"] not in seen]

    step_no = {nid: i + 1 for i, nid in enumerate(order)}
    return order, step_no, unreachable, node_by_id, out_edges


def analyze(nodes, edges):
    """Diyagrami adim listesine cevirir. UI onizlemesi icin de kullanilabilir."""
    order, step_no, unreachable, node_by_id, out_edges = _order_steps(nodes, edges)

    steps = []
    for nid in order:
        node = node_by_id[nid]
        ntype = node.get("type", "process")
        text = (node.get("text") or "").strip() or TYPE_META.get(ntype, {}).get("label", "Adım")
        outs = out_edges.get(nid, [])
        current_step = step_no[nid]

        transitions = []
        for e in outs:
            target = node_by_id.get(e["to"])
            if not target:
                continue
            to_step = step_no.get(e["to"])
            # Hedef adim numarasi bu adimdan kucuk/esitse bu bir DONGU (geri donus)
            is_loop = (to_step is not None) and (to_step <= current_step)
            transitions.append({
                "label": (e.get("label") or "").strip(),
                "to_step": to_step,
                "to_text": (target.get("text") or "").strip()
                           or TYPE_META.get(target.get("type"), {}).get("label", "Adım"),
                "is_loop": is_loop,
            })

        steps.append({
            "step": current_step,
            "type": ntype,
            "type_label": TYPE_META.get(ntype, {}).get("label", ntype.upper()),
            "text": text,
            "detail": (node.get("detail") or "").strip(),
            "image": node.get("image") or "",
            "transitions": transitions,
            "has_loop": any(t["is_loop"] for t in transitions),
        })

    return {"steps": steps, "unreachable_count": len(unreachable)}


# ---------------------------------------------------------------------------
# Adim metni uretimi (dogal, okunur cumleler)
# ---------------------------------------------------------------------------
def _transition_sentences(step):
    trans = step["transitions"]
    ntype = step["type"]

    if ntype == "end":
        return ["<i>Sürecin sonu.</i>"]
    if not trans:
        return []

    def one(t, prefix=""):
        # Dongu (geri donus) oklarini belirgin sekilde yaz
        if t["is_loop"]:
            cond = (" (<b>%s</b>)" % _esc(t["label"])) if t["label"] else ""
            return "%s&#8617; <b>Adım %s</b>&apos;e geri dön%s — %s." % (
                prefix, t["to_step"], cond, _esc(t["to_text"]))
        return "%s&rarr; <b>Adım %s</b> (%s)." % (prefix, t["to_step"], _esc(t["to_text"]))

    if ntype == "decision":
        out = []
        for t in trans:
            lbl = t["label"] or "koşul sağlanırsa"
            out.append(one(t, prefix="Eğer <b>%s</b> ise " % _esc(lbl)))
        return out

    # Karar olmayan adimlar: siradaki adim yazilmaz (dokuman zaten sirali).
    # Yalnizca DONGU (geri donus) varsa yazilir; cunku bu bilgi sira disidir.
    out = []
    for t in trans:
        if t["is_loop"]:
            out.append(one(t))
    return out


def _esc(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# Ekran goruntusu kutusu: her adimda ayni maks. olcu -> duzenli gorunum
IMG_MAX_W = 150 * mm
IMG_MAX_H = 78 * mm


def _framed_image(data_url):
    """base64 data-url -> sabit kutuya sigdirilmis, cerceveli reportlab Image."""
    if not data_url or "," not in data_url:
        return None
    try:
        raw = base64.b64decode(data_url.split(",", 1)[1])
        bio = io.BytesIO(raw)
        iw, ih = ImageReader(bio).getSize()
        if iw <= 0 or ih <= 0:
            return None
        scale = min(IMG_MAX_W / iw, IMG_MAX_H / ih, 1.0)
        # cok kucuk gorselleri de makul buyuklukte goster
        if scale == 1.0 and iw < IMG_MAX_W * 0.5:
            scale = min(IMG_MAX_W / iw, IMG_MAX_H / ih)
        w, h = iw * scale, ih * scale
        bio.seek(0)
        img = Image(bio, width=w, height=h)
        frame = Table([[img]], colWidths=[w + 6], rowHeights=[h + 6])
        frame.setStyle(TableStyle([
            ("BOX", (0, 0), (-1, -1), 0.75, colors.HexColor("#d1d5db")),
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fafafa")),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        return frame
    except Exception:
        return None


# ---------------------------------------------------------------------------
# PDF olusturma
# ---------------------------------------------------------------------------
def build_pdf(analysis_name, nodes, edges, description=""):
    """
    Diyagrami PDF'e cevirir ve bytes olarak dondurur.
    Hata durumunda DiagramError firlatir.
    """
    _register_fonts()
    result = analyze(nodes, edges)
    steps = result["steps"]

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=20 * mm, rightMargin=20 * mm,
        topMargin=18 * mm, bottomMargin=18 * mm,
        title=analysis_name or "Süreç Analizi",
    )

    base_font = "DejaVu" if _FONT_REGISTERED else "Helvetica"
    bold_font = "DejaVu-Bold" if _FONT_REGISTERED else "Helvetica-Bold"

    styles = getSampleStyleSheet()
    h_title = ParagraphStyle("t", parent=styles["Title"], fontName=bold_font,
                             fontSize=22, leading=26, textColor=colors.HexColor("#111827"))
    h_sub = ParagraphStyle("s", parent=styles["Normal"], fontName=base_font,
                           fontSize=10, leading=14, textColor=colors.HexColor("#6b7280"))
    h_step = ParagraphStyle("st", parent=styles["Heading2"], fontName=bold_font,
                            fontSize=13, leading=16, textColor=colors.HexColor("#111827"),
                            spaceBefore=4, spaceAfter=2)
    body = ParagraphStyle("b", parent=styles["Normal"], fontName=base_font,
                          fontSize=10.5, leading=15, textColor=colors.HexColor("#1f2937"))
    trans_style = ParagraphStyle("tr", parent=body, fontSize=10, leading=14,
                                 leftIndent=8, textColor=colors.HexColor("#374151"))
    detail_style = ParagraphStyle("dt", parent=body, fontSize=10, leading=14,
                                  textColor=colors.HexColor("#4b5563"), spaceBefore=2)
    badge_style = ParagraphStyle("bg", parent=styles["Normal"], fontName=bold_font,
                                 fontSize=8, leading=9, textColor=colors.white,
                                 alignment=TA_CENTER)

    story = []

    # --- Baslik blogu ---
    story.append(Paragraph(_esc(analysis_name or "Süreç Analizi"), h_title))
    story.append(Spacer(1, 2))
    meta = "Oluşturulma: %s   ·   Toplam adım: %d" % (
        datetime.now().strftime("%d.%m.%Y %H:%M"), len(steps))
    story.append(Paragraph(meta, h_sub))
    if description:
        story.append(Spacer(1, 6))
        story.append(Paragraph(_esc(description), body))
    story.append(Spacer(1, 8))
    story.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor("#e5e7eb")))
    story.append(Spacer(1, 12))

    if result["unreachable_count"]:
        warn = ParagraphStyle("w", parent=body, textColor=colors.HexColor("#b45309"))
        story.append(Paragraph(
            "⚠ Not: Başlangıçtan ulaşılamayan %d düğüm dokümana dahil edilmedi. "
            "Bağlantıları kontrol edin." % result["unreachable_count"], warn))
        story.append(Spacer(1, 10))

    # --- Adimlar ---
    for step in steps:
        meta = TYPE_META.get(step["type"], TYPE_META["process"])

        badge = Table(
            [[Paragraph(step["type_label"], badge_style)]],
            colWidths=[26 * mm], rowHeights=[7 * mm],
        )
        badge.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), meta["color"]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("ROUNDEDCORNERS", [3, 3, 3, 3]),
        ]))

        title_para = Paragraph("Adım %d — %s" % (step["step"], _esc(step["text"])), h_step)

        header = Table([[badge, title_para]], colWidths=[28 * mm, None])
        header.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (0, 0), 0),
            ("LEFTPADDING", (1, 0), (1, 0), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ]))

        block = [header]

        # aciklama / detay notu
        if step.get("detail"):
            block.append(Spacer(1, 2))
            block.append(Paragraph(_esc(step["detail"]), detail_style))

        # gecis / dongu cumleleri
        sentences = _transition_sentences(step)
        for s in sentences:
            block.append(Paragraph(s, trans_style))

        # ekran goruntusu (sabit kutu)
        img = _framed_image(step.get("image"))
        if img is not None:
            block.append(Spacer(1, 5))
            block.append(img)

        block.append(Spacer(1, 6))
        block.append(HRFlowable(width="100%", thickness=0.5,
                                color=colors.HexColor("#f0f0f0")))
        block.append(Spacer(1, 8))

        story.append(KeepTogether(block))

    # --- Alt bilgi (footer, her sayfada) ---
    def _footer(canvas, doc_):
        canvas.saveState()
        canvas.setFont(base_font, 8)
        canvas.setFillColor(colors.HexColor("#9ca3af"))
        canvas.drawString(20 * mm, 10 * mm, "ihatedocumentation · süreç analizi")
        canvas.drawRightString(A4[0] - 20 * mm, 10 * mm, "Sayfa %d" % doc_.page)
        canvas.restoreState()

    doc.build(story, onFirstPage=_footer, onLaterPages=_footer)
    buf.seek(0)
    return buf.read()
