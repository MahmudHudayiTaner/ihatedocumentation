# ihatedocumentation

Süreç analistlerini kilometrelerce ekran görüntüsünden ve elle yazılmış adım
anlatımlarından kurtarmak için tasarlanmış, **yerelde çalışan** basit bir web
uygulaması.

Fikir tek cümlede: **otomasyon sürecini bir diyagrama dök, tek tıkla adım adım
bir süreç analiz PDF'ine dönüştür.** Üretilen PDF, sayfanın ekran görüntüsü
_değildir_; diyagramdaki her düğüm, PDF'te ayrı bir "adım" olarak yer alır.

## Özellikler

- Üyelik / hesap gerektirmez, tamamen yerelde çalışır.
- Açılışta yerel bir depolama klasörü (`data/`) oluşturur; her analiz bir JSON dosyasıdır.
- Kareli defter arka planlı bir tuvalde sürükle-bırak diyagram editörü.
- Düğüm tipleri: Başlangıç, İşlem, Karar, Girdi/Çıktı, Bitiş.
- Kural: **tek Bitiş**, **bir veya birden çok Başlangıç**.
- Karar dallarına etiket (Evet/Hayır vb.) verilebilir.
- Tek tıkla, diyagramdan üretilen **adım adım süreç analiz PDF'i**.
- Türkçe karakter desteği (gömülü DejaVu fontu ile).

## Kurulum

Python 3.9+ gerekir.

```bash
# 1) Depoyu klonla
git clone https://github.com/<kullanici-adin>/ihatedocumentation.git
cd ihatedocumentation

# 2) (Önerilir) sanal ortam
python -m venv .venv
# Windows:  .venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate

# 3) Bağımlılıklar
pip install -r requirements.txt
```

## Çalıştırma

```bash
python app.py
```

Uygulama `http://127.0.0.1:5000` adresinde açılır (tarayıcı otomatik açılır).
Durdurmak için `Ctrl + C`.

## Kullanım

1. Ana sayfada **Yeni Analiz**'e tıkla.
2. Sol paletten düğüm ekle; düğümü sürükleyerek yerleştir.
3. Bir düğümü diğerine bağlamak için düğümün sağındaki **mavi noktadan** hedef
   düğüme sürükle.
4. Düğüm metnini değiştirmek için **çift tıkla**.
5. Karar düğümünden çıkan oklara etiket ver (Evet/Hayır gibi).
6. Üstten **Kaydet** ile sakla; **PDF'e Dönüştür** ile dokümanı indir.

## Proje yapısı

```
ihatedocumentation/
├── app.py                 # Flask uygulaması + yerel depolama + API
├── pdf_generator.py       # Diyagramı adım adım PDF'e çeviren motor
├── requirements.txt
├── assets/fonts/          # Türkçe için gömülü DejaVu fontları
├── templates/             # index / editor / analyses / about
├── static/css/style.css
├── static/js/editor.js    # Diyagram editörü (bağımsız, saf JS)
└── data/                  # Çalışma zamanında oluşur (git'e girmez)
```

## Yol haritası (fikirler)

- PDF'e diyagramın küçük bir genel görünümünü de ekleme.
- Döngü/geri dönüş oklarının dokümanda daha zengin anlatımı.
- Adımlara ekran görüntüsü / not ekleyebilme.
- Dışa/içe aktarma (JSON).

## Lisans

MIT — bkz. `LICENSE`.
