"""
ihatedocumentation
------------------
Basit, yerel calisan bir surec-analiz ve dokumantasyon araci.
Uyelik yok. `python app.py` ile calisir, tarayicida acilir.

Diyagram ciz -> tek tikla adim adim PDF dokumana cevir.
"""

import os
import json
import uuid
import webbrowser
from datetime import datetime
from threading import Timer

from flask import (
    Flask, render_template, request, jsonify, send_file, abort
)

import pdf_generator

# ---------------------------------------------------------------------------
# Uygulama & depolama
# ---------------------------------------------------------------------------
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")

app = Flask(__name__)


def ensure_storage():
    """Uygulama basladiginda yerel depolama yerini olusturur."""
    os.makedirs(DATA_DIR, exist_ok=True)
    # ilk kez olusuyorsa bilgilendirici bir README birakalim
    readme = os.path.join(DATA_DIR, "_README.txt")
    if not os.path.exists(readme):
        with open(readme, "w", encoding="utf-8") as f:
            f.write(
                "Bu klasor ihatedocumentation analizlerinizi saklar.\n"
                "Her analiz ayri bir .json dosyasidir. Silmek isterseniz "
                "ilgili dosyayi silebilirsiniz.\n"
            )


def _analysis_path(analysis_id):
    # id disaridan geldigi icin path-traversal'a karsi temizle
    safe = "".join(c for c in analysis_id if c.isalnum() or c in "-_")
    if not safe:
        abort(400)
    return os.path.join(DATA_DIR, safe + ".json")


def load_analysis(analysis_id):
    path = _analysis_path(analysis_id)
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_analysis(data):
    if not data.get("id"):
        data["id"] = uuid.uuid4().hex
    now = datetime.now().isoformat(timespec="seconds")
    data.setdefault("created_at", now)
    data["updated_at"] = now
    with open(_analysis_path(data["id"]), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return data


def list_analyses():
    items = []
    for name in os.listdir(DATA_DIR):
        if not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(DATA_DIR, name), "r", encoding="utf-8") as f:
                d = json.load(f)
            items.append({
                "id": d.get("id"),
                "name": d.get("name") or "İsimsiz analiz",
                "created_at": d.get("created_at"),
                "updated_at": d.get("updated_at"),
                "node_count": len(d.get("nodes", [])),
            })
        except (json.JSONDecodeError, KeyError):
            continue
    items.sort(key=lambda x: x.get("updated_at") or "", reverse=True)
    return items


# ---------------------------------------------------------------------------
# Sayfa rotalari
# ---------------------------------------------------------------------------
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/editor")
@app.route("/editor/<analysis_id>")
def editor(analysis_id=None):
    return render_template("editor.html", analysis_id=analysis_id or "")


@app.route("/analyses")
def analyses_page():
    return render_template("analyses.html")


@app.route("/about")
def about_page():
    return render_template("about.html")


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------
@app.route("/api/analyses", methods=["GET"])
def api_list():
    return jsonify(list_analyses())


@app.route("/api/analyses", methods=["POST"])
def api_save():
    data = request.get_json(force=True) or {}
    payload = {
        "id": data.get("id") or None,
        "name": (data.get("name") or "").strip() or "İsimsiz analiz",
        "description": (data.get("description") or "").strip(),
        "nodes": data.get("nodes", []),
        "edges": data.get("edges", []),
    }
    if data.get("id"):
        existing = load_analysis(data["id"])
        if existing:
            payload["created_at"] = existing.get("created_at")
    saved = save_analysis(payload)
    return jsonify(saved)


@app.route("/api/analyses/<analysis_id>", methods=["GET"])
def api_get(analysis_id):
    d = load_analysis(analysis_id)
    if not d:
        abort(404)
    return jsonify(d)


@app.route("/api/analyses/<analysis_id>", methods=["DELETE"])
def api_delete(analysis_id):
    path = _analysis_path(analysis_id)
    if os.path.exists(path):
        os.remove(path)
        return jsonify({"ok": True})
    abort(404)


@app.route("/api/analyze", methods=["POST"])
def api_analyze():
    """Diyagrami adim listesine cevirir (UI onizlemesi / dogrulama icin)."""
    data = request.get_json(force=True) or {}
    try:
        result = pdf_generator.analyze(data.get("nodes", []), data.get("edges", []))
        return jsonify({"ok": True, **result})
    except pdf_generator.DiagramError as e:
        return jsonify({"ok": False, "error": str(e)}), 400


@app.route("/api/generate-pdf", methods=["POST"])
def api_generate_pdf():
    data = request.get_json(force=True) or {}
    name = (data.get("name") or "surec-analizi").strip()
    try:
        pdf_bytes = pdf_generator.build_pdf(
            analysis_name=name,
            nodes=data.get("nodes", []),
            edges=data.get("edges", []),
            description=data.get("description", ""),
        )
    except pdf_generator.DiagramError as e:
        return jsonify({"ok": False, "error": str(e)}), 400

    import io
    safe_name = "".join(c for c in name if c.isalnum() or c in " -_").strip() or "analiz"
    return send_file(
        io.BytesIO(pdf_bytes),
        mimetype="application/pdf",
        as_attachment=True,
        download_name=f"{safe_name}.pdf",
    )


# ---------------------------------------------------------------------------
# Baslatma
# ---------------------------------------------------------------------------
def _open_browser(port):
    webbrowser.open(f"http://127.0.0.1:{port}")


if __name__ == "__main__":
    ensure_storage()
    PORT = int(os.environ.get("PORT", 5000))
    print("=" * 52)
    print("  ihatedocumentation çalışıyor")
    print(f"  Tarayıcı:  http://127.0.0.1:{PORT}")
    print(f"  Depolama:  {DATA_DIR}")
    print("  Durdurmak için: Ctrl + C")
    print("=" * 52)
    # tarayiciyi otomatik ac (reloader iki kez calismasin diye kontrol)
    if not os.environ.get("WERKZEUG_RUN_MAIN"):
        Timer(1.0, _open_browser, args=(PORT,)).start()
    app.run(host="127.0.0.1", port=PORT, debug=False)
