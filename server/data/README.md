# Shadow 离线城市目录

`rhythm-cities.json.gz` 使用 GeoNames 的 2026-11-30 数据，按 CC BY 4.0 授权。目录收录 31,717 个城市或行政驻地，原始数据按人口或首府资格收录，也可能遗漏较小的城镇。原始来源与许可见 [GeoNames](https://www.geonames.org/)、[GeoNames 格式说明](https://download.geonames.org/export/dump/readme.txt)及 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。

`scripts/build-rhythm-cities.py` 选取城市级居民点，去除街区等类型，保留名称、部分别名、一级区划和国家代号，补充简体中文查找名，按人口排序，并把城市中心坐标取整到 0.1 度。服务端只读此压缩包，城市检索在 Shadow 服务内完成。

维护者可下载 [cities15000.zip](https://download.geonames.org/export/dump/cities15000.zip) 和 [admin1CodesASCII.txt](https://download.geonames.org/export/dump/admin1CodesASCII.txt)，使用 Python 3 在临时环境重建。发布包已含目录，部署时可直接使用。

```sh
python3 -m venv /tmp/shadow-city-build
/tmp/shadow-city-build/bin/pip install opencc-python-reimplemented==0.1.7
/tmp/shadow-city-build/bin/python scripts/build-rhythm-cities.py cities15000.zip admin1CodesASCII.txt server/data/rhythm-cities.json.gz
```
