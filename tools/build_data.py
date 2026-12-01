#!/usr/bin/env python3
"""Сборка js/data.js из снимков OpenStreetMap: остановки, дороги и отношения маршрутов.

Запуск (нужен интернет только для этого шага; приложению сборка не требуется):
    python3 tools/build_data.py
Источники: остановки — OpenStreetMap (© участники OSM, ODbL), снимок в tools/osm-stops-snapshot.json;
линии по улицам — собственный маршрутизатор по снимку дорог OSM (tools/osm-roads-snapshot.json),
с приоритетом улиц из OSM-отношений маршрутов и контактной сети троллейбуса. Сеть для сборки не нужна;
обновить снимки: python3 tools/fetch_osm.py
Порядок остановок составлен вручную по описаниям направлений (см. DATA_SOURCES.md) и приближён.
"""
import json, math, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# id: (название, lat, lon, OSM node id) — координаты взяты из OSM-снимка
STOPS = {
  "lazo": ("ул. Лазо (Центр)", 46.82381, 29.48458, 6015469705),
  "lenina": ("ул. Ленина", 46.82205, 29.48301, 4919310325),
  "rynok": ("Центральный рынок", 46.82431, 29.48288, 1096018139),
  "mag10": ("10-й магазин", 46.8188, 29.48146, 4074018913),
  "pervomay": ("Первомайская ул.", 46.81554, 29.47986, 4919310727),
  "pervomay_w": ("Первомайская ул. (запад)", 46.81535, 29.47437, 6367725402),
  "geroev": ("Площадь Героев", 46.80889, 29.48024, 5416233629),
  "moldplod": ("Молдплодовощ", 46.80483, 29.48018, 4919310726),
  "pribor": ("Завод «Прибор»", 46.80344, 29.48588, 4311625506),
  "myaso": ("Мясокомбинат", 46.80049, 29.48711, 5416255411),
  "moldkabel": ("Молдавкабель", 46.7933, 29.49004, 4368419690),
  "timir": ("ул. Тимирязева", 46.78768, 29.49238, 4919310424),
  "shelk": ("Бендерышёлк / Шёлковый", 46.78912, 29.48656, 4073901993),
  "yuzhny": ("Магазин «Южный»", 46.80669, 29.46668, 4397874064),
  "pobedy": ("ул. Победы", 46.8038, 29.46386, 4126936775),
  "leninsky": ("мкр. Ленинский", 46.80068, 29.4616, 4126936776),
  "school10": ("10-я школа", 46.80381, 29.47271, 4313422300),
  "druzhba": ("Центр развлечений «Дружба»", 46.8145, 29.47558, 4086824733),
  "nekrasova": ("ул. Некрасова", 46.81246, 29.47212, 4397874063),
  "echina": ("ул. Ечина", 46.80787, 29.46265, 5167401434),
  "roddom": ("Роддом", 46.8127, 29.45875, 4074018909),
  "bolnica": ("Городская больница", 46.81597, 29.45932, 4074018898),
  "teplo": ("Бендерытеплоэнерго", 46.82216, 29.46137, 4074018910),
  "poly": ("Политехникум", 46.82504, 29.46251, 5167619729),
  "boerz": ("БОЭРЗ", 46.82899, 29.46414, 4162845389),
  "bmz": ("Машиностроительный завод", 46.82738, 29.46319, 4162844591),
  "vlksm": ("ул. 50 лет ВЛКСМ", 46.82995, 29.46123, 4162783494),
  "tornado": ("Магазин «Торнадо»", 46.83106, 29.46443, 4162841890),
  "hmeln": ("Пер. Хмельницкого", 46.83424, 29.46607, 4886201800),
  "kishin": ("ул. Кишинёвская", 46.83813, 29.46503, 4391686359),
  "school9": ("9-я школа", 46.84237, 29.46086, 4919312395),
  "zoi": ("ул. Зои Космодемьянской", 46.84458, 29.46589, 1062096564),
  "solnech": ("ТЦ «Солнечный» (Шериф-11)", 46.84445, 29.46841, 4391686357),
  "dnestr": ("Завод «Днестр» / Бендеры-2", 46.84205, 29.47315, 4391686352),
  "azs": ("Автозаправка (АЗС № 51)", 46.83896, 29.47917, 4391686342),
  "pamyatnik": ("Памятник Русской Славы", 46.83357, 29.48557, 4391699758),
  "tirasp": ("Тираспольская ул. / Автовокзал", 46.82854, 29.48792, 6083503685),
  "yubil": ("Кафе «Юбилейное»", 46.82513, 29.48462, 6083510586),
  "pobedy40": ("ул. 40 лет Победы", 46.84726, 29.46349, 4500826021),
  "ohotny": ("ТЦ «Охотный Ряд» (мкр. Солнечный)", 46.85019, 29.46088, 5168715278),
  "moskov": ("Московская ул.", 46.82207, 29.47743, 6367677315),
  "luch": ("Строймаркет «Луч»", 46.81921, 29.47623, 6369946625),
  "obuv": ("Обувная фабрика", 46.82274, 29.4752, 6103550661),
  "borisrynok": ("Борисовский рынок", 46.82863, 29.45603, None),
  "pioner": ("Пионерская", 46.83578, 29.45525, None),
  "kryange": ("ул. Крянгэ", 46.82462, 29.4548, None),
  "roddom_w": ("Роддом (Борисовка)", 46.81429, 29.45283, 6369974935),
  "konserv": ("Консервный завод", 46.79434, 29.45441, 6367705188),
  "mechta": ("Гиска — «Мечта хозяйки»", 46.78291, 29.44461, 6367769587),
  "school20": ("Гиска — Школа № 20", 46.78107, 29.43979, 6367537419),
  "ulybka": ("Гиска — Бар «Улыбка»", 46.78057, 29.43239, 4905411405),
  "giska_pol": ("Гиска — Поликлиника", 46.781, 29.42744, 6367537415),
  "giska": ("Гиска — Садовая ул.", 46.78712, 29.40966, 4486787593),
  "protyag_f": ("Протягайловка — Фонтан", 46.83071, 29.42631, 6369974938),
  "protyag": ("Протягайловка (конечная)", 46.83774, 29.419, 3656614451),
  "school7": ("Школа № 7 (мкр. Северный)", 46.84449, 29.48096, 1496142378),
  "avtokomb": ("Автокомбинат", 46.85154, 29.4796, 6015468027),
  "varnita": ("Варница", 46.86174, 29.47731, 4070558503),
  "school17": ("Школа № 17", 46.87992, 29.47264, 4128290204),
  "unikum": ("Уникум", 46.89059, 29.46357, 6015468025),
  "gbi3": ("Завод ЖБИ № 3", 46.89108, 29.4582, 6015468023),
  "tim": ("Завод ТИМ", 46.90101, 29.45113, 4128290191),
  "tirasp_c": ("Тираспольская ул. / Автовокзал (к центру)", 46.82868, 29.48648, 1464998740),
  "teremok": ("Теремок (ул. Ермакова)", 46.84476, 29.4575, 4400844329),
  "parkany": ("Парканы-1", 46.8348, 29.50899, 1464998729),
  # стороны дорог «к центру» для кольцевых маршрутов (другие узлы OSM той же остановки)
  "solnech_c": ("ТЦ «Солнечный» (к центру)", 46.84407, 29.4686, 4391686358),
  "dnestr_c": ("Завод «Днестр» (к центру)", 46.8415, 29.47321, 4391686351),
  "azs_c": ("Автозаправка (к центру)", 46.83827, 29.47888, 4391686341),
  "pamyatnik_c": ("Памятник Русской Славы (к центру)", 46.83366, 29.48469, 4074018912),
  "matsneva": ("ул. Мацнева", 46.8554, 29.46176, 6974671585),
  "leningr": ("ул. Ленинградская", 46.85513, 29.46441, 6966747985),
  "tehtech": ("Технологический техникум (Шёлковый)", 46.78559, 29.48843, 4073909819),
  "bendery1": ("Вокзал Бендеры-1", 46.82736, 29.47287, None),
  "bor_m9": ("Борисовка — конечная № 9", 46.82925, 29.45803, 4162821298),
  "slav23": ("ул. Славянская, 23 (конечная № 9А)", 46.84068, 29.44111, None),
  "salut": ("Борисовка — конечная № 17 (маг. «Салют»)", 46.82592, 29.43815, 4997938753),
  # Тирасполь — контрольные пункты маршрутов 19А и 20 (координаты по Nominatim/OSM, приближённо)
  "tir_sheriff": ("Тирасполь — ул. К. Либкнехта, 1 (въезд)", 46.83691, 29.5602, None),
  "tir_borod": ("Тирасполь — Бородинская площадь", 46.83847, 29.58863, None),
  "tir_rynok": ("Тирасполь — Центральный рынок", 46.84005, 29.61592, None),
  "tir_rkb": ("Тирасполь — РКБ (Лечгородок)", 46.8341, 29.64546, None),
}

# type: trolleybus | minibus | bus ; loop=True — кольцевой рейс, иначе туда-обратно
ROUTES = [
  # ---------------- троллейбусы ----------------
  dict(id="t1", type="trolleybus", ref="1", name="ул. Лазо — мкр. Солнечный (поликлиника)", loop=False,
       stops=["lazo","tirasp","pamyatnik","azs","dnestr","solnech","pobedy40","ohotny"],
       basis="Направление и график: bendery.gospmr.org; остановки: OSM relation 1785865"),
  dict(id="t1a", type="trolleybus", ref="1А", name="Кольцо: Лазо — Солнечный — Мацнева — Ленинградская — Лазо", loop=True,
       stops=["lazo","tirasp","pamyatnik","azs","dnestr","solnech","pobedy40","ohotny","matsneva","leningr","solnech_c","dnestr_c","azs_c","pamyatnik_c","yubil"],
       basis="Коридор: ru.wikiroutes.info (1А), transphoto.org/city/118; график: bendery.gospmr.org"),
  dict(id="t2", type="trolleybus", ref="2", name="ул. Лазо — Бендерышёлк (Шёлковый)", loop=False,
       stops=["lazo","lenina","mag10","pervomay","geroev","moldplod","pribor","myaso","moldkabel","timir","shelk"],
       basis="Направление и график: bendery.gospmr.org; остановки: OSM relation 1787239"),
  dict(id="t3", type="trolleybus", ref="3", name="ул. Лазо — мкр. Ленинский (Космонавтов)", loop=False,
       stops=["lazo","lenina","mag10","pervomay","yuzhny","pobedy","leninsky"],
       basis="Направление и график: bendery.gospmr.org; остановки: OSM relation 1788300"),
  dict(id="t4", type="trolleybus", ref="4", name="Кольцо: Лазо — Ечина — Бендерского Восстания — Кишинёвская — Лазо", loop=True,
       stops=["lazo","mag10","druzhba","nekrasova","echina","roddom","bolnica","teplo","poly","boerz","hmeln","kishin","school9","solnech","dnestr","azs","pamyatnik","tirasp_c"],
       basis="Коридор: transphoto.org/city/118; график: bendery.gospmr.org; остановки: OSM relation 1788341"),
  dict(id="t5", type="trolleybus", ref="5", name="Кольцо: Лазо — Кишинёвская — 50 лет ВЛКСМ — Ечина — Лазо", loop=True,
       stops=["lazo","tirasp","pamyatnik","azs","dnestr","solnech","zoi","school9","kishin","hmeln","tornado","vlksm","poly","teplo","bolnica","roddom","echina","nekrasova","druzhba","mag10"],
       basis="Коридор: transphoto.org/city/118; график: bendery.gospmr.org; остановки: OSM relation 1788408"),
  dict(id="t5a", type="trolleybus", ref="5А", name="Кольцо: Лазо — Солнечный — Ермакова (Теремок) — Кишинёвская — Крянгэ — Лазо", loop=True,
       stops=["lazo","pamyatnik","azs","dnestr","solnech","zoi","teremok","school9","kishin","hmeln","tornado","vlksm","borisrynok","kryange","teplo","bolnica","roddom","echina","druzhba","pervomay","mag10","lenina"],
       basis="Порядок остановок и улицы: OSM relation 9440249 (по ул. Ермакова до Теремка, затем по Кишинёвской); коридор: transphoto.org/city/118; график: bendery.gospmr.org"),
  dict(id="t19a", type="trolleybus", ref="19А", name="ул. Лазо — Парканы — Тирасполь (РКБ)", loop=False,
       stops=["lazo","tirasp","parkany","tir_sheriff","tir_borod","tir_rynok","tir_rkb"],
       basis="Коридор: transphoto.org/city/117, bendery.tv (объединение с № 19); график: bendery.gospmr.org; точки в Тирасполе приближены"),
  # ---------------- маршрутные такси ----------------
  dict(id="m1", type="minibus", ref="1", name="Шёлковый (Индустриальная) — Центральный рынок", loop=False,
       stops=["tehtech","timir","moldkabel","myaso","pribor","geroev","pervomay","luch","moskov","rynok"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); график: Решение № 1838"),
  dict(id="m3", type="minibus", ref="3", name="Молдавкабель — мкр. Ленинский — Центральный рынок", loop=False,
       stops=["moldkabel","school10","leninsky","pobedy","yuzhny","pervomay","mag10","lenina","rynok"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); график: bendery.gospmr.org"),
  dict(id="m4", type="minibus", ref="4", name="Центральный рынок — с. Гиска", loop=False,
       stops=["rynok","lenina","moskov","pervomay_w","nekrasova","yuzhny","pobedy","konserv","mechta","school20","ulybka","giska_pol","giska"],
       basis="Маршрут: Решение № 1542 (МУП «БТУ»); остановки: OSM relation 9439853; график: Решение № 1838"),
  dict(id="m5", type="minibus", ref="5", name="Кольцо: Бендеры-1 — Ленинский — Борисовка — Солнечный — рынок", loop=True,
       stops=["bendery1","moskov","luch","druzhba","nekrasova","echina","roddom_w","kryange","vlksm","tornado","hmeln","kishin","school9","solnech","dnestr","azs_c","pamyatnik_c","tirasp_c","yubil","lazo","rynok"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); зимний график: Решение № 1838"),
  dict(id="m6", type="minibus", ref="6", name="Центральный рынок — с. Протягайловка", loop=False,
       stops=["rynok","lenina","moskov","luch","pervomay_w","nekrasova","echina","roddom_w","protyag_f","protyag"],
       basis="Маршрут: Решение № 1542 (МУП «БТУ»); остановки: OSM relation 9441900; график: Решение № 1838"),
  dict(id="m6a", type="minibus", ref="6А", name="Центральный рынок — с. Протягайловка (6А)", loop=False,
       stops=["rynok","lenina","moskov","luch","pervomay_w","nekrasova","echina","roddom_w","protyag_f","protyag"],
       basis="Маршрут: Решение № 1542 (МУП «БТУ»); коридор как № 6 (отличие трасс не установлено); график: bendery.gospmr.org"),
  dict(id="m7", type="minibus", ref="7", name="Центральный рынок — Северный — Варница — Уникум", loop=False,
       stops=["rynok","lazo","pamyatnik","azs","school7","avtokomb","varnita","school17","unikum"],
       basis="Маршрут: Решение № 1542 (МУП «БТУ»); остановки: OSM relation 6147879; график: Решение № 1838"),
  dict(id="m9", type="minibus", ref="9", name="Центральный рынок — Солнечный — Борисовка", loop=False,
       stops=["rynok","lazo","tirasp","pamyatnik","azs","dnestr","solnech","zoi","school9","kishin","hmeln","tornado","vlksm","bor_m9"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); график: bendery.gospmr.org"),
  dict(id="m9a", type="minibus", ref="9А", name="Центральный рынок — Борисовка — ул. Славянская, 23", loop=False,
       stops=["rynok","lazo","tirasp","pamyatnik","azs","dnestr","solnech","zoi","school9","kishin","hmeln","tornado","vlksm","bor_m9","slav23"],
       basis="Маршрут и конечная: Решение № 1542, bendery.gospmr.org; коридор как № 9 (справочный), участок до Славянской приближён"),
  dict(id="m10", type="minibus", ref="10", name="Кольцо: Бендеры-1 — Солнечный — Борисовка — Ечина — рынок", loop=True,
       stops=["bendery1","obuv","tirasp","pamyatnik","azs","dnestr","solnech","school9","kishin","hmeln","tornado","vlksm","kryange","roddom_w","roddom","echina","nekrasova","druzhba","mag10","lenina","rynok"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный), порядок остановок приближён; зимний график: Решение № 1838"),
  dict(id="m12", type="minibus", ref="12", name="Солнечный (поликлиника) — Борисовка — Ленинский — Шёлковый", loop=False,
       stops=["ohotny","pobedy40","zoi","school9","kishin","hmeln","borisrynok","roddom_w","echina","pobedy","leninsky","school10","moldplod","myaso","moldkabel","timir","shelk"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com; график: bendery.gospmr.org"),
  dict(id="m13", type="minibus", ref="13", name="мкр. Солнечный (поликлиника) — Центральный рынок", loop=False,
       stops=["pobedy40","solnech_c","dnestr_c","azs_c","pamyatnik_c","yubil","rynok"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); график: bendery.gospmr.org"),
  dict(id="m17", type="minibus", ref="17", name="Центральный рынок — Борисовка (маг. «Салют»)", loop=False,
       stops=["rynok","moskov","luch","pervomay_w","nekrasova","echina","roddom_w","salut"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный); положение конечной приближено; график: bendery.gospmr.org"),
  dict(id="m20", type="minibus", ref="20", name="Бендеры (рынок) — Парканы — Тирасполь", loop=False,
       stops=["rynok","lazo","tirasp","parkany","tir_sheriff","tir_borod","tir_rynok"],
       basis="Маршрут: Решение № 1542; коридор: ru.wikiroutes.info (справочный); точки в Тирасполе приближены"),
  dict(id="m24", type="minibus", ref="24", name="Варница (Северный, МЭЗ) — Борисовка — мкр. Ленинский", loop=False,
       stops=["varnita","avtokomb","school7","dnestr","solnech","school9","kishin","hmeln","tornado","vlksm","kryange","roddom_w","echina","leninsky"],
       basis="Маршрут: Решение № 1542; коридор: i-pmr.com (справочный), трасса приближена; график: bendery.gospmr.org"),
  # ---------------- льготные автобусные рейсы ----------------
  dict(id="b6", type="bus", ref="6", name="Льготный: Центральный рынок — с. Протягайловка", loop=False,
       stops=["rynok","lenina","moskov","luch","pervomay_w","nekrasova","echina","roddom_w","protyag_f","protyag"],
       basis="Льготные рейсы № 6/6А (отметка «Л» в графике): bendery.gospmr.org, Решение № 1838"),
  dict(id="b7", type="bus", ref="7", name="Льготный: Центральный рынок — Варница — завод ТИМ", loop=False,
       stops=["rynok","lazo","pamyatnik","azs","school7","avtokomb","varnita","school17","unikum","gbi3","tim"],
       basis="Льготные рейсы № 7: Решение № 1838; остановки: OSM relation 6147879"),
]

def dist(a, b):
    R = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2*R*math.asin(math.sqrt(h))

# ---------------------------------------------------------------------------
#  Привязка к улицам: собственный маршрутизатор по снимку дорог OSM
#  (tools/osm-roads-snapshot.json, скачивается tools/fetch_osm.py).
#  Почему не OSRM: публичный OSRM ищет кратчайший путь для легковой машины
#  и срезал углы через дворы и проезды (v1.2: № 5А шёл дворами южнее ул. Ермакова).
#  Здесь:  * дворовые проезды (service), жилые зоны и частные дороги исключены;
#          * магистральные улицы дешевле жилых;
#          * троллейбусы держатся улиц с контактной сетью (trolley_wire в OSM);
#          * если в OSM есть отношение маршрута, его улицы сильно предпочтительнее.
# ---------------------------------------------------------------------------
import heapq

# OSM-отношения маршрутов (направления «туда» и «обратно»), снимок tools/osm-route-relations.json
OSM_RELATIONS = {
  "t1": [1785865, 1785866], "t1a": [1785865, 1785866], "t2": [1787239, 1787240], "t3": [1788300, 1788301],
  "t4": [1788341, 1788342], "t5": [1788408, 1788409], "t5a": [9440249], "t19a": [1789231, 1789230],
  "m4": [9439853, 9439852], "m6": [9441900, 9441899], "m6a": [9441900, 9441899], "b6": [9441900, 9441899],
  "m7": [6147879], "b7": [6147879], "m24": [6572080],
}
CLASS_COST = {"trunk": 1.0, "primary": 1.0, "secondary": 1.05, "tertiary": 1.15, "trunk_link": 1.0, "primary_link": 1.0,
              "secondary_link": 1.05, "tertiary_link": 1.15, "motorway": 1.0, "motorway_link": 1.0, "unclassified": 1.4,
              "road": 1.6, "residential": 1.9, "busway": 1.0, "service": 1.9}

ROADS = json.load(open(os.path.join(HERE, "osm-roads-snapshot.json")))
RELS = json.load(open(os.path.join(HERE, "osm-route-relations.json")))
NODES = {int(k): tuple(v) for k, v in ROADS["nodes"].items()}

def _edges():
    out = []  # (from, to, length_m, way_id, tags)
    for wid, tags, nds in ROADS["ways"]:
        if tags.get("access") in ("private", "no") and tags.get("psv") not in ("yes", "designated") and tags.get("bus") not in ("yes", "designated"):
            continue
        if tags.get("highway") == "service" and not (tags.get("trolley_wire") or tags.get("psv") in ("yes", "designated") or tags.get("bus") in ("yes", "designated")):
            continue
        ow = tags.get("oneway")
        if tags.get("oneway:psv") == "no" or tags.get("oneway:bus") == "no": ow = "no"
        if tags.get("junction") in ("roundabout", "circular") and ow is None: ow = "yes"
        for i in range(len(nds) - 1):
            u, v = nds[i], nds[i + 1]
            if u not in NODES or v not in NODES: continue
            L = dist(NODES[u], NODES[v])
            if ow != "-1": out.append((u, v, L, wid, tags))
            if ow not in ("yes", "1", "true", "-1"): out.append((v, u, L, wid, tags))
    return out

EDGES = _edges()
GRAPH_NODES = sorted({e[0] for e in EDGES} | {e[1] for e in EDGES})

def graph_for(route):
    rel_ways = set()
    for rid in OSM_RELATIONS.get(route["id"], []):
        rel_ways.update(RELS[str(rid)]["ways"])
    trolley = route["type"] == "trolleybus"
    adj = {}
    for u, v, L, wid, tags in EDGES:
        c = CLASS_COST.get(tags.get("highway"), 2.0)
        if trolley and not tags.get("trolley_wire"): c *= 3.0
        if wid in rel_ways: c *= 0.4
        adj.setdefault(u, []).append((v, L * c, L))
    return adj

def _project(p, a, b):
    kx = 111320 * math.cos(math.radians(p[0])); ky = 110540
    bx, by = (b[1] - a[1]) * kx, (b[0] - a[0]) * ky; px, py = (p[1] - a[1]) * kx, (p[0] - a[0]) * ky
    L = bx * bx + by * by
    t = 0.0 if L == 0 else max(0.0, min(1.0, (px * bx + py * by) / L))
    return t, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

_VID = [0]
def snap_candidates(p, adj, k=6, radius=60):
    """Проекции остановки на ближайшие участки улиц (по одной на улицу OSM).
    Точка проекции становится временным узлом графа: так остановка на магистрали
    привязывается к самой магистрали, а не к узлу соседнего переулка."""
    best = {}
    for u, v, L, wid, tags in EDGES:
        a, b = NODES[u], NODES[v]
        if min(a[0], b[0]) - 0.001 > p[0] or max(a[0], b[0]) + 0.001 < p[0] or min(a[1], b[1]) - 0.0014 > p[1] or max(a[1], b[1]) + 0.0014 < p[1]:
            continue
        t, q = _project(p, a, b)
        d = dist(p, q)
        if d <= radius and (wid not in best or d < best[wid][0] - 0.01):
            best[wid] = (d, u, v, t, q)
    out = []
    for d, u, v, t, q in sorted(best.values())[:k]:
        _VID[0] -= 1; x = _VID[0]; NODES[x] = q
        # временные рёбра u→x→v (и обратно, если улица двусторонняя) с той же «ценой» за метр
        for (a, bb) in ((u, v), (v, u)):
            e = [w for w in adj.get(a, ()) if w[0] == bb]
            if not e: continue
            _, wcost, L = e[0]; f = wcost / L if L else 1.0
            l1 = dist(NODES[a], q); l2 = dist(q, NODES[bb])
            adj.setdefault(a, []).append((x, l1 * f, l1)); adj.setdefault(x, []).append((bb, l2 * f, l2))
        out.append((d, x))
    if not out:  # точка в стороне от улиц (приближённая конечная) — ближайший узел вообще
        out = [min(((dist(p, NODES[n]), n) for n in GRAPH_NODES))]
    return out

def route_line(route, pts):
    """Витерби по остановкам: одна многоисточниковая «Дейкстра» на каждый перегон."""
    adj = graph_for(route)
    cands = [snap_candidates(p, adj) for p in pts]
    cost = {n: off * 4 for off, n in cands[0]}
    legs = []
    for i in range(1, len(pts)):
        targets = {n: off for off, n in cands[i]}
        best, prev, origin = dict(cost), {}, {n: n for n in cost}
        heap = [(c, n) for n, c in cost.items()]; heapq.heapify(heap)
        left = set(targets)
        while heap and left:
            c, u = heapq.heappop(heap)
            if c > best.get(u, 1e18): continue
            left.discard(u)
            for v, w, _ in adj.get(u, ()):
                nc = c + w
                if nc < best.get(v, 1e18):
                    best[v] = nc; prev[v] = u; origin[v] = origin[u]; heapq.heappush(heap, (nc, v))
        new = {n: best[n] + off * 4 for n, off in targets.items() if n in best}
        if not new: raise SystemExit(f"{route['id']}: нет пути по дорогам к остановке № {i}")
        legs.append((prev, origin))
        cost = new
    # обратный проход
    end = min(cost, key=cost.get)
    path = [end]
    stop_nodes = {end}
    for prev, origin in reversed(legs):
        seg = []
        n = path[0]
        while n in prev:
            n = prev[n]; seg.append(n)
        path = list(reversed(seg)) + path
        stop_nodes.add(path[0])
    path = cut_spurs(path, keep=stop_nodes)
    line = [NODES[n] for n in path]
    # убрать повторы подряд
    out = [line[0]]
    for q in line[1:]:
        if q != out[-1]: out.append(q)
    return out

def cut_spurs(path, max_len=250, keep=frozenset()):
    """Убирает «заезды-тупики»: путь ушёл в сторону и вернулся в тот же узел
    (разворот у остановки на отростке дороги). Транспорт так не ездит."""
    out, seen, cum = [], {}, [0.0]
    for n in path:
        if out:
            cum.append(cum[-1] + dist(NODES[out[-1]], NODES[n]))
        if n in seen and cum[-1] - cum[seen[n]] <= max_len and not any(m in keep for m in out[seen[n] + 1:]):
            k = seen[n]
            for m in out[k + 1:]: seen.pop(m, None)
            del out[k + 1:]; del cum[k + 1:]
            continue
        seen[n] = len(out); out.append(n)
    return out

def u_turns(line):
    """Развороты на 180° посреди улицы — признак плохой привязки (для проверки)."""
    bad = []
    for i in range(1, len(line) - 1):
        a, b, c = line[i - 1], line[i], line[i + 1]
        v1 = (b[0] - a[0], (b[1] - a[1]) * 0.685); v2 = (c[0] - b[0], (c[1] - b[1]) * 0.685)
        n1 = math.hypot(*v1); n2 = math.hypot(*v2)
        if n1 and n2 and (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2) < -0.95: bad.append(b)
    return bad

def simplify(pts, tol=4.0):
    if len(pts) < 3: return pts
    def perp(p, a, b):
        # в метрах, локальная проекция
        kx = 111320*math.cos(math.radians(a[0])); ky = 110540
        ax, ay = 0, 0; bx, by = (b[1]-a[1])*kx, (b[0]-a[0])*ky; px, py = (p[1]-a[1])*kx, (p[0]-a[0])*ky
        L = bx*bx + by*by
        if L == 0: return math.hypot(px, py)
        t = max(0, min(1, (px*bx + py*by)/L))
        return math.hypot(px - t*bx, py - t*by)
    dmax, idx = 0, 0
    for i in range(1, len(pts)-1):
        dd = perp(pts[i], pts[0], pts[-1])
        if dd > dmax: dmax, idx = dd, i
    if dmax > tol:
        return simplify(pts[:idx+1], tol)[:-1] + simplify(pts[idx:], tol)
    return [pts[0], pts[-1]]

def main():
    out_routes = []
    lines = {}
    for r in ROUTES:
        pts = [(STOPS[s][1], STOPS[s][2]) for s in r["stops"]]
        if r["loop"]: pts = pts + [pts[0]]
        key = (tuple(r["stops"]), r["loop"], r["type"], tuple(OSM_RELATIONS.get(r["id"], [])))
        if key not in lines:
            raw = route_line(r, pts)
            for b in u_turns(raw): print(f"  ! {r['id']}: разворот в {b[0]:.5f},{b[1]:.5f}", file=sys.stderr)
            lines[key] = simplify(raw, 2.0)
        line = lines[key]
        line = [(round(a, 6), round(b, 6)) for a, b in line]
        cum = [0.0]
        for i in range(1, len(line)): cum.append(cum[-1] + dist(line[i-1], line[i]))
        # позиция каждой остановки вдоль линии (монотонно)
        stops_d, start, prev_d = [], 0, 0.0
        for si, s in enumerate(r["stops"]):
            p = (STOPS[s][1], STOPS[s][2]); best = None
            if si == 0 and dist(p, line[0]) < 200:
                stops_d.append({"id": s, "d": 0}); start = 0; prev_d = 0.0
                continue
            for i in range(start, len(line)-1):
                a, b = line[i], line[i+1]
                for k in range(0, 11):
                    q = (a[0]+(b[0]-a[0])*k/10, a[1]+(b[1]-a[1])*k/10)
                    if cum[i] + dist(a, q) < prev_d - 0.5: continue  # только дальше по ходу
                    dd = dist(p, q)
                    if best is None or dd < best[0] - 0.01:
                        best = (dd, i, cum[i] + dist(a, q))
                if best and best[0] < 25 and i > best[1] + 40: break
            stops_d.append({"id": s, "d": round(best[2])})
            if best[0] > 80: print(f"  ! {r['id']} {s}: остановка в {best[0]:.0f} м от линии", file=sys.stderr)
            start = best[1]; prev_d = best[2]
        straight = sum(dist(pts[i], pts[i+1]) for i in range(len(pts)-1))
        print(f"{r['id']}: {len(line)} точек, {cum[-1]/1000:.1f} км (по прямой {straight/1000:.1f} км)")
        out_routes.append({k: r[k] for k in ("id","type","ref","name","loop","basis")} | {
            "line": line, "length": round(cum[-1]), "stops": stops_d})
    stops = {k: {"name": v[0], "lat": v[1], "lng": v[2], "osm": v[3]} for k, v in STOPS.items()}
    data = {"generated": time.strftime("%Y-%m-%d"), "stops": stops, "routes": out_routes}
    with open(os.path.join(ROOT, "js", "data.js"), "w", encoding="utf-8") as f:
        f.write("/* Сгенерировано tools/build_data.py. Остановки: © участники OpenStreetMap (ODbL). "
                "Линии: по улицам OSM (tools/build_data.py). Порядок остановок приближён, см. DATA_SOURCES.md */\n")
        f.write("window.BENDERY_DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")

if __name__ == "__main__":
    main()
