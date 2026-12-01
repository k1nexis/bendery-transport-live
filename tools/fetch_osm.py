#!/usr/bin/env python3
"""Обновление снимков OpenStreetMap для tools/build_data.py (нужен интернет; приложению не нужен).

    python3 tools/fetch_osm.py && python3 tools/build_data.py

Скачивает через Overpass API:
  * osm-roads-snapshot.json   — улицы Бендер, Парканов и Тирасполя (без дворовых проездов) с узлами;
  * osm-route-relations.json  — состав OSM-отношений маршрутов (улицы и остановки).
Данные © участники OpenStreetMap, лицензия ODbL.
"""
import json, os, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter",
           "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
BBOX = "46.76,29.38,46.91,29.67"
RELATIONS = [1785865, 1785866, 1787239, 1787240, 1788300, 1788301, 1788341, 1788342, 1788408, 1788409,
             1789230, 1789231, 6147879, 6572080, 9439852, 9439853, 9440249, 9441899, 9441900]

def overpass(query):
    for attempt in range(9):
        url = MIRRORS[attempt % len(MIRRORS)]
        try:
            req = urllib.request.Request(url, data=("data=" + urllib.parse.quote(query)).encode(),
                                         headers={"User-Agent": "BenderyTransportLive-build/1.2"})
            return json.load(urllib.request.urlopen(req, timeout=180))
        except Exception as e:
            print("  повтор", url, e, file=sys.stderr); time.sleep(3 + attempt * 2)
    raise SystemExit("Overpass API недоступен — попробуйте позже")

def main():
    hw = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|road|busway"
    d = overpass(f"""[out:json][timeout:180];
(way["highway"~"^({hw})$"]({BBOX});
 way["highway"="service"]["trolley_wire"]({BBOX});
 way["highway"="service"]["psv"]({BBOX});
 way["highway"="service"]["bus"]({BBOX}););
out body; >; out skel qt;""")
    keep = ("highway", "oneway", "junction", "trolley_wire", "access", "motor_vehicle", "psv", "bus", "name",
            "oneway:psv", "oneway:bus", "oneway:trolleybus")
    ways = [e for e in d["elements"] if e["type"] == "way"]
    roads = {"ways": [[w["id"], {k: v for k, v in w["tags"].items() if k in keep}, w["nodes"]] for w in ways],
             "nodes": {e["id"]: [round(e["lat"], 7), round(e["lon"], 7)] for e in d["elements"] if e["type"] == "node"}}
    json.dump(roads, open(os.path.join(HERE, "osm-roads-snapshot.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print("улиц:", len(roads["ways"]), "узлов:", len(roads["nodes"]))
    r = overpass("[out:json][timeout:120];relation(id:%s);out body;" % ",".join(map(str, RELATIONS)))
    rels = {str(e["id"]): {"ref": e["tags"].get("ref"), "name": e["tags"].get("name"),
                           "ways": [m["ref"] for m in e["members"] if m["type"] == "way" and m["role"] in ("", "forward", "backward")],
                           "stops": [m["ref"] for m in e["members"] if m["type"] == "node"]} for e in r["elements"]}
    json.dump(rels, open(os.path.join(HERE, "osm-route-relations.json"), "w"), ensure_ascii=False, indent=0)
    print("отношений маршрутов:", len(rels))

if __name__ == "__main__":
    main()
