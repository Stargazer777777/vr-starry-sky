import lookup from '../vendor/tz.js';
import {skyAt} from './sky.js';

const minute = 60000, day = 1440*minute;
const pad = n => String(n).padStart(2,'0');
const sample = {latitude:32, longitude:120};
const sources = {sample:'示例位置',device:'设备定位',manual:'手动位置'};

export function validSite(latitude, longitude) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
         Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

export function coordinates(latitude,longitude,digits = 2) {
  return Math.abs(latitude).toFixed(digits) + '°' + (latitude < 0 ? 'S' : 'N') + '  ' +
         Math.abs(longitude).toFixed(digits) + '°' + (longitude < 0 ? 'W' : 'E');
}

export function bearing(body) {
  if (!body.up) return '地平线下';
  const direction = ['北','东北','东','东南','南','西南','西','西北'][Math.round(body.azimuth/45)%8];
  return direction + ' ' + Math.round(body.altitude) + '°';
}

function formatter(site, source) {
  const options = {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
  if (source !== 'sample') {
    try {
      const timeZone = lookup(site.latitude,site.longitude);
      return new Intl.DateTimeFormat('en-GB',{...options,timeZone});
    } catch { /* Older browsers may lack a newly assigned IANA zone. */ }
  }
  return new Intl.DateTimeFormat('en-GB',options);
}

// A wall-clock reading encoded with UTC fields, independent of the headset's
// own zone. Only the controls use this representation. The sky always uses UTC.
function civilTime(format, utc) {
  const fields = {};
  for (const {type,value} of format.formatToParts(utc)) fields[type] = Number(value);
  return Date.UTC(fields.year,fields.month-1,fields.day,fields.hour,fields.minute);
}

export class Observation {
  constructor(savedSite) {
    this.live = true;
    this.utc = Date.now();
    if (validSite(savedSite?.latitude,savedSite?.longitude)) this.setSite(savedSite,'manual');
    else this.setSite(sample,'sample');
  }

  setSite({latitude,longitude}, source) {
    if (!validSite(latitude,longitude)) throw new RangeError('经纬度超出范围');
    this.site = {latitude,longitude};
    this.source = source;
    this.format = formatter(this.site,source);
    this.zone = this.format.resolvedOptions().timeZone;
    this.update(this.live ? Date.now() : this.utc,true);
  }

  update(utc, force = false) {
    if (!force && this.utc === utc) return;
    const changed = force || Math.floor(this.utc/minute) !== Math.floor(utc/minute);
    this.utc = utc;
    this.sky = skyAt(utc,this.site.latitude,this.site.longitude);
    if (!changed) return;
    this.civil = civilTime(this.format,utc);
    const date = new Date(this.civil);
    this.date = date.toISOString().slice(0,10);
    this.minutes = date.getUTCHours()*60 + date.getUTCMinutes();
    this.clock = pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes());
    const offset = this.civil/minute - Math.floor(utc/minute);
    this.offset = 'UTC' + (offset < 0 ? '−' : '+') + pad(Math.floor(Math.abs(offset)/60)) + ':' + pad(Math.abs(offset)%60);
  }

  tick() {
    // A quarter second of sidereal motion is about one arcsecond. Always
    // resample wall time so sleep and background tabs cannot cause drift.
    if (this.live) this.update(Math.floor(Date.now()/250)*250);
  }

  now() {
    this.live = true;
    this.update(Date.now());
  }

  shift(ms) {
    if (!ms) return;
    this.live = false;
    this.update(this.utc + ms);
  }

  setLocal(minutes, date = this.date) {
    const target = Date.parse(date + 'T00:00:00Z') + minutes*minute;
    if (!Number.isFinite(target)) return;
    // Start on the current side of a DST fold. For a missing wall time
    // (spring forward), advance by the length of the gap.
    const first = Math.floor(this.utc/minute)*minute + target-this.civil;
    const adjustment = target-civilTime(this.format,first);
    const second = first + adjustment;
    this.live = false;
    this.update(!adjustment || civilTime(this.format,second) === target ? second : Math.max(first,second));
  }

  changeDay(delta) {
    this.setLocal(this.minutes,new Date(this.civil + delta*day).toISOString().slice(0,10));
  }

  get mode() { return this.live ? '实时' : '预览'; }
  get label() { return this.mode + ' · ' + this.date.slice(5).replace('-','/') + '  ' + this.clock; }
}

// Only a manually chosen fallback is stored. A delayed permission response
// must never replace a newer edit or the result of a more recent request.
const siteKey = 'starry-sky.site';
export function readSite() {
  try { return JSON.parse(localStorage.getItem(siteKey)); } catch { return null; }
}

export function createLocator(observation, onChange) {
  let request = 0, pending = false, status = '', retryTimer;
  function cancel() {
    clearTimeout(retryTimer);
    request++;
    pending = false;
    status = '';
  }
  function manual(latitude,longitude) {
    if (!validSite(latitude,longitude)) return false;
    cancel();
    observation.setSite({latitude,longitude},'manual');
    try { localStorage.setItem(siteKey,JSON.stringify(observation.site)); } catch { /* session only */ }
    onChange(true);
    return true;
  }
  function locate() {
    cancel();
    const token = request;
    function finish(message,site) {
      if (token !== request) return;
      clearTimeout(retryTimer);
      pending = false;
      status = message;
      if (site) observation.setSite(site,'device');
      onChange(true);
    }
    if (!window.isSecureContext) return finish('定位需要 HTTPS 或本机连接');
    try {
      const geolocation = navigator.geolocation;
      if (!geolocation) return finish('浏览器不支持定位');
      pending = true;
      status = '正在定位';
      onChange(false);
      // The browser timeout can exclude time spent waiting for permission.
      // Allow a retry even if the prompt never became visible inside XR.
      retryTimer = setTimeout(() => finish('等待定位，可重试'),12000);
      geolocation.getCurrentPosition(({coords}) => {
        if (!validSite(coords?.latitude,coords?.longitude)) return finish('定位数据无效');
        finish('',coords);
      }, error => finish(error?.code === 1 ? '未获定位权限' : error?.code === 3 ? '定位超时' : '定位不可用'),
      {enableHighAccuracy:false,timeout:10000,maximumAge:0});
    } catch { finish('定位不可用'); }
  }
  return {
    locate, manual, cancel,
    get pending() { return pending; },
    get message() { return [status,sources[observation.source]].filter(Boolean).join(' · '); },
  };
}
