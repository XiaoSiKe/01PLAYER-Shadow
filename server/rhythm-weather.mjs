import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { localDay } from './domain-common.mjs';
import { localTimestamp } from './health-input.mjs';

const presets = [
  [1796236,'shanghai','上海'], [1816670,'beijing','北京'], [1809858,'guangzhou','广州'],
  [1795565,'shenzhen','深圳'], [1808926,'hangzhou','杭州'], [1815286,'chengdu','成都'],
  [1791247,'wuhan','武汉'], [1799962,'nanjing','南京'], [1819729,'hong-kong','香港'], [2332459,'lagos','拉各斯'],
];
export const rhythmRegions = presets.map(([,key,label]) => ({key,label}));
const presetsById = new Map(presets.map(([id,key,label]) => [id,{key,label}]));
const countryNames = new Intl.DisplayNames(['zh-CN'],{type:'region'});
const fold = text => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
let citiesByKey;

function directory() {
  if (citiesByKey) return citiesByKey;
  const file = new URL('./data/rhythm-cities.json.gz',import.meta.url);
  const rows = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  const cities = new Map(), labels = new Map(), countries = new Map();
  for (const [id,name,country,division,lat,lon,searchNames] of rows) {
    if (!countries.has(country)) countries.set(country,countryNames.of(country));
    const preset = presetsById.get(id);
    const key = preset?.key ?? 'geo-' + id;
    const label = preset?.label ?? [name,division,countries.get(country)].filter(Boolean).join(' · ');
    const names = preset ? searchNames + fold(preset.label) + '|' + fold(preset.key) + '|' : searchNames;
    const city = { id,key,label,lat,lon,names };
    cities.set(key,city);
    labels.set(label,(labels.get(label) ?? 0) + 1);
  }
  for (const city of cities.values()) {
    if (labels.get(city.label) > 1) city.label += ' · ' + (city.lat/10).toFixed(1) + '°, ' + (city.lon/10).toFixed(1) + '° (#' + city.id + ')';
  }
  citiesByKey = cities;
  return cities;
}

function findCity(key) {
  if (typeof key !== 'string' || !key) return null;
  const id = /^geo-([1-9]\d{0,8})$/.exec(key);
  if (!id && !rhythmRegions.some(region => region.key === key)) return null;
  return directory().get((id && presetsById.get(Number(id[1]))?.key) || key) ?? null;
}
export const validRhythmRegion = key => key === '' || !!findCity(key);
export function selectedRhythmRegion(key) {
  const city = findCity(key);
  return city ? {key,label:city.label} : null;
}

// Local-only lookup; the query never enters an upstream URL, log or database.
export function searchRhythmRegions(input) {
  if (typeof input !== 'string' || !/^[\p{L}][\p{L}\p{M}\d ·.'’\-]{0,47}$/u.test(input.trim()))
    throw Object.assign(Error('请输入城市名称。'),{status:400});
  const query = '|' + fold(input.trim());
  const full = query + '|';
  const exact = [], prefix = [];
  // Directory order is descending published population within each match rank.
  for (const city of directory().values()) {
    if (city.names.includes(full)) {
      exact.push({key:city.key,label:city.label});
      if (exact.length === 8) break;
    } else if (prefix.length < 8 && city.names.includes(query)) prefix.push({key:city.key,label:city.label});
  }
  return [...exact,...prefix].slice(0,8);
}

function weatherLabel(code) {
  if (code === 0 || code === 1) return '晴或少云';
  if (code === 2 || code === 3) return '多云或阴';
  if (code === 45 || code === 48) return '有雾';
  if ([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(code)) return '有雨';
  if ([71,73,75,77,85,86].includes(code)) return '有雪';
  if ([95,96,99].includes(code)) return '可能有雷暴';
  return '天气概况暂缺';
}

export async function readRhythmWeather({regionKey,day,timezone,signal},fetcher=fetch) {
  const city = findCity(regionKey);
  if (!city || !/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  try {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude:(city.lat/10).toFixed(1),longitude:(city.lon/10).toFixed(1),start_date:day,end_date:day,
      timezone:'auto',timeformat:'unixtime',daily:'weather_code,sunset',
    }).toString();
    const timeout = AbortSignal.timeout(4500);
    const res = await fetcher(url,{redirect:'error',signal:signal ? AbortSignal.any([timeout,signal]) : timeout});
    if (!res.ok) return null;
    const {daily,timezone:cityZone} = await res.json();
    const start = daily?.time?.[0];
    if (typeof cityZone !== 'string' || !Number.isSafeInteger(start) || localDay(start*1000,cityZone) !== day) return null;
    const sunset = daily.sunset?.[0];
    const hasSunset = Number.isSafeInteger(sunset) && localDay(sunset*1000,cityZone) === day;
    const local = hasSunset ? localTimestamp(sunset*1000,timezone) : null;
    return {summary:weatherLabel(daily.weather_code?.[0]),regionLabel:city.label,day,
      sunsetLocal:local?.slice(11,16) ?? null, ...(local && local.slice(0,10) !== day && {sunsetDate:local.slice(0,10)})};
  } catch { return null; }
}
