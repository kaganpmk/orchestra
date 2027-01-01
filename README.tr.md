# Orchestra

**Hermes Desktop için canlı paralel-ajan paneli.** Her sohbet oturumu için bir kutu; kutunun içinde
yalnızca **o an çalışan** alt ajanlar — rol, görev ve geçen süre. Kutunun üzerine gelince yerinde
büyür, görevlerin tamamı görünür; tıklayınca o sohbete gider.

![Hermes kenar çubuğunda Orchestra paneli](docs/panel.png)

![Bir oturumun altında çalışan alt ajanlar](docs/agents.png)

---

## Kurulum

```bash
hermes plugins install orchestra
```

Orchestra küratörlü Hermes plugin katalogunda (`hermes plugins search orchestra`), o yüzden düz
adı yeterli. `https://github.com/kaganpmk/orchestra` git adresi doğrudan kaynak olarak hâlâ çalışır.

Sonra üç kısa adım:

1. **Hermes Desktop'ı yeniden başlat.** Plugin'in masaüstü yarısı açılışta yükleniyor.
2. **Capabilities → Plugins → Orchestra → enable.** Yeni plugin'ler kapalı gelir; bu adımı
   atlarsan panel hiç görünmez.
3. Panel hâlâ ekranda değilse: **Layout editor → çift tık** (yerleşimi sıfırlar, kayıtlı bütün
   panelleri yerine koyar).

Durum çubuğuna ayrıca aktif ajan · alt ajan sayısını gösteren `N·M` rozeti eklenir.

### Elle kurulum

Bu klasörü `%LOCALAPPDATA%\hermes\plugins\orchestra\` altına kopyala
(Linux: `~/.local/share/hermes/plugins/`, macOS: `~/Library/Application Support/hermes/plugins/`)
ve yeniden başlat. Hermes `desktop/` yarısını kendisi `desktop-plugins/` altına kopyalar.

## Gereksinimler

- Hermes Agent **>= 0.23.0** (masaüstü uygulaması).
- **Kanban panosu** — panel `kanban.db`'yi okur. Çalışan kart yoksa yine canlı oturumları kompakt
  kartlar halinde listeler.
- Kart başlıkları rol önekiyle başlamalı, ör. `arbiter: parser'ı incele`. Kartı doğru role
  yerleştiren şey bu önektir; yoksa kart profilinin ilk rolüne düşer.

## Yapılandırma

İşçi profilleri rollere eşlenir. Varsayılanlar:

```yaml
plugins:
  orchestra:
    profiles:
      researcher: [explorer, oracle, observer]
      writer: [fixer, designer]
      auditor: [proctor, arbiter, paladin, hunter]
      default: [orchestrator]
```

Profil isimlerin farklıysa `config.yaml` içinde eşlemeyi değiştir — 30 saniyede bir yeniden
okunur, yeniden başlatma gerekmez:

```yaml
plugins:
  orchestra:
    profiles:
      arastirmaci: [explorer, oracle, observer]
      yazici: [fixer, designer]
      denetci: [proctor, arbiter, paladin, hunter]
```

## Nasıl çalışır

| Parça | Yol | Nerede koşar |
|---|---|---|
| Arayüz | `desktop/plugin.js` | Masaüstü renderer'ı, `@hermes/plugin-sdk` üzerinden |
| API | `dashboard/plugin_api.py` | Gateway süreci, `/api/plugins/orchestra/` altında |

Backend `kanban.db` ve `state.db` dosyalarını **salt-okunur** (`mode=ro`) açar; dispatcher'ın yazma
işlemleri hiç engellenmez. Döndürdüğü alanlar:

- `sessions[]` — canlı sohbetler, `topic` (oturumun ilk kullanıcı mesajı) ve `since_last` ile
- `agents[]` — çalışan kartlar, `role` ve kartı açan `session` ile
- `roster[]`, `counts`, `queue`, `lang`

### Kart hangi oturuma ait

`tasks.session_id` pratikte boş kalıyor, bu yüzden kart şu sırayla eşleştirilir:

1. kart gövdesindeki `<!-- session:<id> -->` işareti (kesin — kartı açarken yaz),
2. kartın **workspace'i**: son mesajlarında o klasörden bahseden oturum,
3. kart oluşmadan hemen önce mesaj yazan oturum,
4. hiçbiri tutmazsa kart kendi `diğer oturum` kutusuna gider — asla tahmini bir ebeveyne bağlanmaz.

## Diller

Panel `config.yaml` içindeki `display.language` ayarını izler ve Hermes'in kataloğu olan bütün
dillerde metin taşır: `en tr de es fr it pt ru uk ar ja ko zh zh-hant hu af ga`.

## Performans

Windows 11, 16 GB, Hermes 0.23 üzerinde ölçüldü:

| | |
|---|---|
| `/status` gecikmesi | **0.27 ms** (200 çağrı ortalaması; bağlantılar ve konular cache'te) |
| Yük | Dakikada 15 çağrı → **4.1 ms/dk** ≈ tek çekirdeğin %0.007'si |
| Poll aralığı | Ajan varsa 4 s, boşta 12 s, pencere arkada **tamamen durur** |
| Ek süreç | **yok** — API gateway'in içinde koşar |
| Arayüz maliyeti | Küçük bir React ağacı, sayaçlar için saniyede bir yeniden çizim |
| Paket boyutu | ~32 KB JS + ~30 KB Python, bağımlılık yok |

## Kaldırma

```bash
hermes plugins remove orchestra
```

Bu komut `plugins/orchestra/` klasörünü siler ve `plugins.enabled` listesinden çıkarır. Geriye iki
iz kalır, ikisi de zararsız ama temizlemek kolay:

- `desktop-plugins/orchestra/` — uygulama bir sonraki açılışta budar; kalırsa klasörü elle sil.
- `config.yaml` içindeki `plugins.orchestra` bloğu (profil eşlemen) — `hermes config unset plugins.orchestra`.

Sonra Hermes Desktop'ı yeniden başlat: panel ve durum çubuğu rozeti gider.

## Lisans

MIT — bkz. [LICENSE](LICENSE).

---

[English README](README.md)
