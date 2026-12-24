# Delivery map

The buyer can mark the delivery point on a map in the checkout. The map is optional: the text of the address
always stays, and an order without a point is valid. The staff and the assigned courier see the point and open it in a map app.

## Parts and licences

| Part | Version | Licence |
| --- | --- | --- |
| MapLibre GL JS | 6.23.1 | BSD-3-Clause |
| PMTiles reader | 4.5.0 | BSD-3-Clause |
| Protomaps basemap style | 5.7.2 | BSD-3-Clause |
| Map data (OpenStreetMap, built by Protomaps) | Tile schema 4 | ODbL 1.0 |

The style and the data must have the same major tile schema. Update them together.
The style uses no sprite and no glyph files. The device draws the letters, so nothing else has to be hosted.

ODbL requires the visible text **© OpenStreetMap** with a link to its copyright page. The map always shows it.
Do not hide it with CSS. A changed copy of the map data must stay under ODbL. Orders and pins are no part of that data.

## The map file

The map is one static file, `/maps/uzbekistan.pmtiles`, on the same origin. There is no tile server and no paid API.
The file is not in git. The interfaces show the map buttons only after the server proved that it has the file.

```sh
make maps MAP_BUILD=YYYYMMDD
```

This command extracts Uzbekistan from a daily build of [Protomaps](https://maps.protomaps.com/builds/) into `.local-maps/`.
`pnpm exec vite apps/storefront` serves that directory in development. Never use the Protomaps URL in the
interfaces, because it does not permit hotlinks. The same is true for tile.openstreetmap.org and demo tiles.

`tests/fixtures/toshkent.pmtiles` (310 KB, zoom 14 and 15, about 2 km²) is a part of the same data under ODbL. The browser tests use it.

`tests/fixtures/samarkand.pmtiles` (629,886 bytes) is a regional test extract from the same attributed Protomaps build of 23 December 2026, archive URL
[build.protomaps.com/20261223.pmtiles](https://build.protomaps.com/20261223.pmtiles). It preserves original OpenStreetMap vector tiles and metadata (ODbL 1.0). Only 18 actual tiles at zooms 14 and 15 surrounding 39.653° N, 66.969° E are included (z14 x=11238–11240, y=6222–6224; z15 x=22478–22480, y=12445–12447; upstream ETag `dce479298ac6a148d5f98a3b1c2714be-524`); no live customer location is used. The regional test validates the PMTiles v3 header, HTTP 206 ranges, the original roads layer including Registon ko‘chasi, OpenStreetMap attribution, and a simulated confirmed point. SHA-256: `67e770839d14b01bfd1a96aff1b2db253071482cca4fdd351f78c535c87e37af`.
Both local fixture files are under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) and [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright). They are limited test extracts, not a complete map or proof that a mobile production server has published the full country file.

Sizes of the build 20261223 for `infra/uzbekistan.geojson` (a rough outline, not an official border), from `extract --dry-run`:

| Maximum zoom | Size |
| --- | --- |
| 14 | 166 MB |
| 15 (default, has all buildings) | 338 MB |

A rectangle around the country has 601 MB at zoom 15. `MAP_ZOOM=14` halves the file, but the houses get less exact.

### Publish the file

1. Run `make maps` on a work computer.
2. Copy the file to a directory of the web server that no release replaces.
3. Set `TEZROQ_MAPS_DIR` to that directory and add the `/maps` routes of `infra/Caddyfile.root-routes`.
   The default is `/var/lib/tezroq/maps`. Only `uzbekistan.pmtiles` is public. Without the variable, the directory or
   the file the server starts, and every path below `/maps` is a 404. `CADDY=/path/to/caddy sh tests/caddy.sh` checks this.
4. Check that `curl -s -r 0-6 https://HOST/maps/uzbekistan.pmtiles` prints `PMTiles` and that an unknown file gets 404.

For an update, copy the new file beside the old one and rename it. The reader notices the new ETag and starts again.

### Another host

Build the interfaces with `VITE_MAP_TILES_URL=https://HOST/FILE.pmtiles` to use a CDN or object storage.
That host must answer `Range` with 206 and send:

```
Access-Control-Allow-Origin: https://<the origin of the interfaces>
Access-Control-Allow-Headers: Range, If-Match
Access-Control-Expose-Headers: Content-Range, Content-Length, ETag
```

## Traffic and cost

Measured in Chromium at 360 px with an extract of Toshkent, Samarqand and one village (17 MB). The full file has larger directories, so
the first requests can be somewhat larger.

| Step | Map requests | Map data |
| --- | --- | --- |
| Checkout without the map | 1 | 7 bytes |
| Map opened with the whole country | 4 | 79 KB |
| Then the current position | 5 | 108 KB |
| Then three moves and two zooms | 7 | 164 KB |
| Preview for the courier | 3 to 4 | 17 to 54 KB |

The first opening also loads the map code: about 430 KB with gzip (276 KB page code, 144 KB worker, 10 KB CSS). The browser keeps it.
The checkout itself does not load it. Local opening took 1.4 seconds without a network delay. This is no measurement of a mobile network.

An estimate: 10 000 map sessions a month are about 6 GB and 70 000 GET requests when nobody has a cache.
The own server needs 338 MB of disk and no more memory or processor time than for other static files.

## The point

- The pin is always in the middle and the buyer moves the map below it. **Manzilni tasdiqlash** works only after the buyer
  chose a point and came near enough to see streets. The first view of the country is never a point.
- **Hozirgi joylashuvim** asks for the position once. Telegram 8.0 and later uses its LocationManager. An older version and a browser use
  `navigator.geolocation`. There is no request without a tap and no tracking.
- After a refusal the buyer moves the pin by hand. Telegram gets no second request, only the button **Sozlamalarni ochish**.
- A position that comes after a manual move, or after the sheet closed, is ignored.
- Nothing leaves the page before the order. The order has the latitude, the longitude, the source and, for an unmoved position, the accuracy.
  Altitude, course and speed never leave the phone.
- A changed address needs a new confirmation. More details at the end of the same address keep the point. Before checkout, the current zone and tariff are recalculated and a changed price requires fresh consent. After the order exists, its financial snapshot is immutable; a staff address correction is within the already agreed tariff, and a different-priced zone requires a new agreement/order rather than a silent charge.
- The point for another recipient, saved or confirmed on the map, belongs to the name and the phone. After a change of one of them it does not go into the order.
- The point changes neither the zone nor the fee. There is no reverse geocoding.

The server checks the range, refuses 0,0, keeps six decimals and sets the time. It cannot prove that the person is there.

| Status | Meaning |
| --- | --- |
| `confirmed` | A pin that a person placed, or a position with an accuracy up to 100 meters |
| `approximate` | A confirmed position with a worse accuracy |
| `unconfirmed` | Only the text is known. The answer has no coordinates |

## Who sees it

The order detail has the point for members with `customer.read` and for the assigned courier. The delivery list has none.
The coordinates are not in public links, in the audit log, in Telegram messages or in error messages.

**Yandex Maps’da ochish** and **Google Maps’da ochish** open the map app, or its web page when the phone has no app. The links have only the
coordinates. The page contacts these services only after a tap. Check the terms of Yandex for commercial use before the launch.

## Storage

| Place | Rule |
| --- | --- |
| `order_history.location` | A copy per version of the address. It stays with the order |
| `addresses.location`, `recipients.location` | Only with **Keyingi buyurtma uchun saqlash**. Deleted together with the saved data |

A saved point goes into the form only after a tap. The point of another recipient never becomes the point of the buyer.

## Rollout and rollback

Apply migration 071, update the API, publish the map file and then publish the interfaces.
The old interfaces work with the new API.

To turn the map off, remove the map file. The checkout then works with the text only.
To roll back, publish the previous interfaces and then the previous API. It runs on the new schema, but orders and address edits have no point then.
Down of 071 refuses to run while confirmed points exist.

### O‘z kuryeri · B21.23

Buyurtma, topshirish va to‘lov holatlari alohida. Sotuvchi tayyor buyurtmaga
faol kuryerni tanlaydi; tayinlash (va almashtirish) ombor chiqimi emas.
Mahsulot kuryerga haqiqatan berilganda bron bir marta sarflanadi. Mijozga
topshirilishi alohida savdo faktidir; naqd qoldiq to‘lanmaguncha buyurtma
yakunlanmaydi. Qayta yuborilgan bir xil so‘rov takroriy chiqim yaratmaydi.

COD qoldig‘i bo‘lsa kuryer naqd qabul qilish uchun vakolatli xodim tomonidan
oldindan belgilanishi kerak. Faqat joriy kuryer haqiqiy tushumni yozishi
mumkin. Kassir o‘sha yozuvning pulini qabul qiladi; bu ikkinchi mijoz kirimi
emas. Eski kuryer qayta tayinlanganda manzil va amal ruxsatini yo‘qotadi.
Topshirilgan yoki yetkazilmagan jo‘natmada kontakt qayta ko‘rsatilmaydi.

Yetkazilmagan mahsulot: sabab → qaytmoqda → qator bo‘yicha ombor qabul
qiladi va yaroqli miqdorni tasdiqlaydi. Bekor qilish, qaytishni ma’qullash
yoki kuryerga berishning o‘zi qoldiqni tiklamaydi. Faqat haqiqiy, sifat
tekshiruvidan o‘tgan miqdor erkin qoldiqqa qaytariladi.
