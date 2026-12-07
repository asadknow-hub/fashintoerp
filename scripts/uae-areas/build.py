# Builds the list of UAE areas with where each is, from two public sources:
#   - OpenStreetMap place names (c) OpenStreetMap contributors, ODbL
#   - GeoNames (geonames.org), CC BY 4.0
#   - extras.json: a few well-known places neither has under the name
#     people write, looked up one by one and checked by hand
#
# usage: build.py <dir with osm-XX.json> <AE.txt> <extras.json> <out.json>
#
#   osm-XX.json  one file for each emirate (AZ AJ DU FU RK SH UQ): what an
#                Overpass query gives for the emirate's area, asking for
#                node/way/relation[place~"city|town|suburb|quarter|neighbourhood|village|hamlet|island"]
#                and way/relation[landuse=residential][name], with "out center tags"
#   AE.txt       the United Arab Emirates file of download.geonames.org/export/dump
#
# The result is src/data/uae-areas.json: { city: [[name, lat, lon], ...] }.
# The cities are the ones of the order screen (src/lib/locations.ts).
import json, re, sys, math, unicodedata, collections

osm_dir, geonames, extras_file, out = sys.argv[1:5]
EMIRATE = {"AZ": "Abu Dhabi", "AJ": "Ajman", "DU": "Dubai", "FU": "Fujairah", "RK": "Ras Al Khaimah", "SH": "Sharjah", "UQ": "Umm Al Quwain"}
ADMIN1 = {"01": "Abu Dhabi", "02": "Ajman", "03": "Dubai", "04": "Fujairah", "05": "Ras Al Khaimah", "06": "Sharjah", "07": "Umm Al Quwain"}
ORD = {"first": "1", "second": "2", "third": "3", "fourth": "4", "fifth": "5", "sixth": "6", "seventh": "7", "eighth": "8", "ninth": "9", "tenth": "10"}

def ascii_name(s):
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace("ʻ", "'").replace("ʼ", "'").replace("’", "'").replace("‘", "'").replace("`", "'")
    return s if all(ord(c) < 128 for c in s) else None

def key(s):
    s = s.lower().replace("&", " and ")
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"['’]", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    words = [ORD.get(w, w) for w in s.split()]
    return " ".join(words)

SHORT = {"ICAD", "ADCO", "JAFZA", "DIFC", "IMPZ", "KIZAD", "ADNOC", "DAFZA", "DAMAC", "EMAAR"}
SMALL = {"al", "ar", "as", "ad", "an", "ash", "at", "az", "by", "of", "the", "and", "bin", "bint", "bu", "el"}

def tidy(name):
    # "Calero, Damac Hills, Dubai" -> "Calero"; "Al Khabeesi;Al Khibeesi" -> "Al Khabeesi"
    name = re.split(r"[;,]", name)[0].replace("#", "")
    name = re.sub(r"\s+", " ", name).strip(" ,.-")
    words = []
    for index, word in enumerate(name.split(" ")):
        if word == "AL":
            word = "Al"
        elif word.isupper() and word.isalpha() and len(word) > 3 and word not in SHORT:
            word = word.capitalize()  # "Al SHNOUF 5" -> "Al Shnouf 5"
        elif word.islower() and word.isalpha() and (index == 0 or word not in SMALL):
            word = word.capitalize()  # "Garden city" -> "Garden City"
        words.append(word)
    return " ".join(words)

JUNK = re.compile(r"/|^\w\s|^district\s+\d|\b(students?|workers|bachelors)\b|^(cluster|block|phase|sector|zone|plot|building|bldg|villa|villas|compound|camp|unnamed|road|street|gate|tower|parking|area)\b|\b(staff|accommodation|accomodation|labou?r|camp|school|mosque|hotel|resort|mall|parking|warehouse|hospital|clinic|farm|farms|palace|station|plant|substation|cemetery|graveyard|road|street|rd|st|highway|bridge|roundabout|housing for|quarters)\b", re.I)
CODE = re.compile(r"^[A-Za-z]{1,5}[-_ ]?\d+([-_]\w+)*$|_|^\d|^[A-Z]{1,3}\d", )

def city_of(emirate, lat, lon):
    # The Al Ain region is the east of the emirate of Abu Dhabi.
    if emirate == "Abu Dhabi" and lon >= 55.15 and lat <= 24.95:
        return "Al Ain"
    return emirate

rows = []  # (city, name, lat, lon, rank)   rank: lower is better known
RANK = {"city": 0, "town": 1, "suburb": 2, "quarter": 3, "neighbourhood": 3, "village": 4, "island": 4, "hamlet": 5, "landuse": 6}
for code, emirate in EMIRATE.items():
    for el in json.load(open(f"{osm_dir}/osm-{code}.json"))["elements"]:
        t = el.get("tags", {})
        kind = t.get("place") or "landuse"
        raw = t.get("name:en") or t.get("int_name") or t.get("name") or ""
        name = ascii_name(raw)
        if not name:
            continue
        name = tidy(name)
        if len(name) < 3 or len(name) > 48 or CODE.search(name):
            continue
        if kind == "landuse" and (JUNK.search(name) or len(name) < 5):
            continue
        lat = el.get("lat") or el.get("center", {}).get("lat")
        lon = el.get("lon") or el.get("center", {}).get("lon")
        if lat is None:
            continue
        rows.append((city_of(emirate, lat, lon), name, lat, lon, RANK.get(kind, 5)))

GEO_RANK = {"PPLC": 0, "PPLA": 0, "PPL": 4, "PPLX": 3, "ADM3": 3, "PPLL": 5, "PPLF": 5}
for line in open(geonames, encoding="utf-8"):
    f = line.rstrip("\n").split("\t")
    cls, code, admin1 = f[6], f[7], f[10]
    if not ((cls == "P" and code in GEO_RANK) or (cls == "A" and code == "ADM3")) or admin1 not in ADMIN1:
        continue
    name = ascii_name(f[1]) or f[2]
    name = tidy(name)
    if len(name) < 3 or len(name) > 48 or CODE.search(name) or JUNK.search(name):
        continue
    lat, lon = float(f[4]), float(f[5])
    rows.append((city_of(ADMIN1[admin1], lat, lon), name, lat, lon, GEO_RANK[code] + 0.5))

def km(a, b, c, d):
    return math.hypot((a - c) * 111.0, (b - d) * 111.0 * math.cos(math.radians(a)))

# One of each name in a city: the best known kind wins; the same name far
# away in the same city (more than 6 km) is another place, kept too only
# when it is a suburb or better.
rows.sort(key=lambda r: (r[4], r[1]))
by = collections.defaultdict(list)
kept = []
for city, name, lat, lon, rank in rows:
    k = (city, key(name))
    if not k[1]:
        continue
    if by[k]:
        continue
    by[k].append((lat, lon))
    kept.append((city, name, round(lat, 4), round(lon, 4), rank))

result = collections.defaultdict(list)
for city, name, lat, lon, rank in kept:
    result[city].append([name, lat, lon])

# The places added by hand, and the other names a place goes by.
extras = json.load(open(extras_file))
def have(city, name):
    return next((r for r in result[city] if key(r[0]) == key(name)), None)
for city, name, lat, lon in extras["places"]:
    if not have(city, name):
        result[city].append([name, round(lat, 4), round(lon, 4)])
for city, name, known in extras["same"]:
    at = have(city, known)
    assert at, (city, known)
    if not have(city, name):
        result[city].append([name, at[1], at[2]])
for city in result:
    result[city].sort(key=lambda r: r[0].lower())
json.dump(result, open(out, "w"), ensure_ascii=True, separators=(",", ":"))
for city in sorted(result):
    print(city, len(result[city]))
print("total", sum(len(v) for v in result.values()))
