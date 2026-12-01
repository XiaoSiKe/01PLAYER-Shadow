"""Build the bundled city directory from local GeoNames files (see server/data/README.md)."""
import argparse
import gzip
import io
import json
import re
import unicodedata
import zipfile
from pathlib import Path
from opencc import OpenCC

han = re.compile(r'[\u3400-\u9fff]{1,32}')
places = re.compile(r'PPL(?:C|A[2-5]?|G)?')
simplify = OpenCC('t2s').convert


def search_name(text):
    lowered = unicodedata.normalize('NFKD', text).lower()
    return ''.join(c for c in lowered if unicodedata.category(c)[0] in ('L', 'N'))


def records(cities_file, divisions_file):
    divisions = {}
    for line in divisions_file.read_text(encoding='utf-8').splitlines():
        code, name, *_ = line.split('\t')
        divisions[code] = name

    cities = []
    with zipfile.ZipFile(cities_file) as archive, archive.open('cities15000.txt') as data:
        for line in io.TextIOWrapper(data, encoding='utf-8'):
            fields = line.rstrip('\r\n').split('\t')
            if not places.fullmatch(fields[7]):
                continue
            key, name, ascii_name, alternatives, lat, lon = fields[:6]
            country, division = fields[8], fields[10]
            aliases = alternatives.split(',')
            chinese = [a for a in aliases if han.fullmatch(a)]
            simplified = list(dict.fromkeys(simplify(a) for a in chinese))
            label = name
            if country in ('CN', 'TW', 'HK', 'MO'):
                # Prefer the published city name and its 市 form over a historic nickname.
                chinese_name = next((a[:-1] for a in simplified if a.endswith('市') and a[:-1] in simplified), None)
                if chinese_name or simplified:
                    label = chinese_name or simplified[0]
            # Large cities have many familiar translated names. For smaller
            # places retain local scripts and useful Latin spelling variants.
            population = int(fields[14] or 0)
            native = []
            script_counts = {}
            for a in aliases:
                if not a or a.isascii() or not a[0].isalpha() or han.fullmatch(a):
                    continue
                script = unicodedata.name(a[0], '').split(' ')[0]
                if script_counts.get(script, 0) < 3:
                    native.append(a)
                    script_counts[script] = script_counts.get(script, 0) + 1
            searchable = [label, name, ascii_name, *simplified, *chinese, *(aliases if population >= 1_000_000 else native)]
            names = dict.fromkeys(search_name(a) for a in searchable if a and len(a) <= 48 and a[0].isalpha())
            row = [int(key), label, country, divisions.get(country + '.' + division, division),
                   round(float(lat)*10), round(float(lon)*10), '|' + '|'.join(names) + '|']
            cities.append((population, row))
    cities.sort(key=lambda pair: (-pair[0], pair[1][0]))
    return [row for _, row in cities]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cities_zip', type=Path)
    parser.add_argument('admin1_tsv', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    rows = records(args.cities_zip, args.admin1_tsv)
    payload = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    args.output.write_bytes(gzip.compress(payload, compresslevel=9, mtime=0))
    print(f'{len(rows)} cities, {args.output.stat().st_size:,} compressed bytes')
