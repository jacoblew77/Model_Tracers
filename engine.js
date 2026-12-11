/**
 * Model Tracers — Multi-Model (NOAA GFS & ECMWF IFS) 8-Level Column Loader,
 * Native NWP Omega vs. O'Brien (1970) Kinematic Continuity Switcher,
 * Toggleable Sub-Grid Convective Updrafts & Petterssen (RK2) Trajectory Engine
 */
(function (global) {
  'use strict';

  var EARTH_R = 6371000; // meters
  var RD = 287.05;       // J / (kg K)
  var GRAV = 9.80665;    // m / s^2
  var SUBSTEPS = 4;      // 15-minute Petterssen (1956) RK2 sub-steps per hour
  var BASEMAP_CACHE_NAME = 'model-tracers-ne50m-v1';
  var BASEMAP_CACHE_KEY = 'https://model-tracers.local/ne50m-v1.json';
  var MTR2_FILE_CACHE_NAME = 'model-tracers-mtr2-files-v2';
  var DEM_CACHE_NAME = 'model-tracers-dem-v1';
  var MAX_CLIENT_RETRY_WAIT_MS = 4800;

  var ALL_LEVELS = ['10m', '925hPa', '850hPa', '700hPa', '600hPa', '500hPa', '400hPa', '250hPa'];

  var MOISTURE_BASIN_PRESET = {
    minLat: -10,
    maxLat: 65,
    minLon: -165,
    maxLon: -45,
    nLat: 21,
    nLon: 29,
    liveFallbackNLat: 13,
    liveFallbackNLon: 17,
    label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
  };

  var LEVEL_PRESSURE_HPA = {
    '10m': 1000,
    '925hPa': 925,
    '850hPa': 850,
    '700hPa': 700,
    '600hPa': 600,
    '500hPa': 500,
    '400hPa': 400,
    '250hPa': 250
  };

  var FIELD_METADATA = {
    u:     { key: 'u',     label: 'Zonal Wind',          unit: 'm/s',   scope: 'level',  monotonic: false },
    v:     { key: 'v',     label: 'Meridional Wind',     unit: 'm/s',   scope: 'level',  monotonic: false },
    gh:    { key: 'gh',    label: 'Geopotential Height', unit: 'dam',   scope: 'level',  monotonic: false },
    temp:  { key: 'temp',  label: 'Temperature',         unit: '°C',    scope: 'level',  monotonic: false },
    td:    { key: 'td',    label: 'Dewpoint',            unit: '°C',    scope: 'level',  monotonic: false },
    rh:    { key: 'rh',    label: 'Relative Humidity',   unit: '%',     scope: 'level',  monotonic: true, clampMin: 0, clampMax: 100 },
    omega: { key: 'omega', label: 'Vertical Velocity',   unit: 'Pa/s',  scope: 'level',  monotonic: false },
    mslp:  { key: 'mslp',  label: 'Mean Sea Level Pres', unit: 'hPa',   scope: 'column', monotonic: false },
    prcp:  { key: 'prcp',  label: 'Precipitation Rate',  unit: 'mm/hr', scope: 'column', monotonic: true, clampMin: 0 },
    pwat:  { key: 'pwat',  label: 'Precipitable Water',  unit: 'mm',    scope: 'column', monotonic: true, clampMin: 0 },
    cape:  { key: 'cape',  label: 'CAPE',                unit: 'J/kg',  scope: 'column', monotonic: true, clampMin: 0 }
  };

  var MODEL_REGISTRY = {
    gfs: {
      id: 'gfs',
      shortLabel: 'GFS',
      name: 'NOAA GFS',
      endpoint: 'https://api.open-meteo.com/v1/gfs',
      elevationEndpoint: 'https://api.open-meteo.com/v1/elevation',
      staticDataDirs: ['./data/gfs', './data'],
      metaUrls: [
        'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
        'https://openmeteo.s3.amazonaws.com/data/ncep_gfs025/static/meta.json'
      ],
      pastDays: 7,
      forecastDays: 7,
      availabilityLagSec: 4 * 3600 + 20 * 60
    },
    ecmwf: {
      id: 'ecmwf',
      shortLabel: 'ECMWF',
      name: 'ECMWF IFS',
      endpoint: 'https://api.open-meteo.com/v1/ecmwf',
      elevationEndpoint: 'https://api.open-meteo.com/v1/elevation',
      staticDataDirs: ['./data/ecmwf'],
      metaUrls: [
        'https://api.open-meteo.com/data/ecmwf_ifs025/static/meta.json',
        'https://openmeteo.s3.amazonaws.com/data/ecmwf_ifs025/static/meta.json'
      ],
      pastDays: 7,
      forecastDays: 7,
      availabilityLagSec: 7 * 3600 + 30 * 60
    }
  };

  var loadedLevels = {};
  var loadedColumns = {};

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function formatUnixCycleTag(unixSec) {
    var d = new Date(unixSec * 1000);
    var yyyy = d.getUTCFullYear();
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    var dd = String(d.getUTCDate()).padStart(2, '0');
    var hh = String(Math.floor(d.getUTCHours() / 6) * 6).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd + 'T' + hh + 'Z';
  }

  function estimateExpectedCycleTag(modelCfg) {
    var lagSec = modelCfg.availabilityLagSec || 15600;
    return formatUnixCycleTag(Math.floor(Date.now() / 1000) - lagSec);
  }

  async function resolveLatestModelCycle(modelCfg) {
    var fallbackTag = estimateExpectedCycleTag(modelCfg);
    if (!modelCfg.metaUrls || !modelCfg.metaUrls.length) return fallbackTag;

    for (var i = 0; i < modelCfg.metaUrls.length; i++) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 2500);
      try {
        var res = await fetch(modelCfg.metaUrls[i], { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (res.ok) {
          var meta = await res.json();
          if (meta && typeof meta.last_run_initialisation_time === 'number' && meta.last_run_initialisation_time > 1700000000) {
            return formatUnixCycleTag(meta.last_run_initialisation_time);
          }
        }
      } catch (e) {
        clearTimeout(timer);
      }
    }
    return fallbackTag;
  }

  function findClosestNowIdx(times) {
    var nowSec = Math.floor(Date.now() / 1000);
    var nowIdx = Math.floor(times.length / 2);
    var bestDiff = Infinity;
    for (var ti = 0; ti < times.length; ti++) {
      var diff = Math.abs(times[ti] - nowSec);
      if (diff < bestDiff) { bestDiff = diff; nowIdx = ti; }
    }
    return nowIdx;
  }

  function attachUnifiedFields(domainObj) {
    var fields = domainObj.fields || {};
    var coreKeys = ['u', 'v', 'gh', 'mslp', 'temp', 'td', 'rh', 'prcp', 'pwat', 'cape', 'omega'];
    for (var i = 0; i < coreKeys.length; i++) {
      var k = coreKeys[i];
      if (domainObj[k] && !fields[k]) fields[k] = domainObj[k];
      else if (fields[k] && !domainObj[k]) domainObj[k] = fields[k];
    }
    domainObj.fields = fields;
    domainObj.nowIdx = findClosestNowIdx(domainObj.times);
    loadedLevels[domainObj.modelId + '_' + domainObj.cycleTag + '_' + domainObj.level] = domainObj;
    return domainObj;
  }

  /**
   * Unit-safe hydrostatic conversion of Open-Meteo vertical_velocity_<level> to pressure velocity omega (Pa/s).
   * Open-Meteo returns geometric w (+ upward) in wind_speed_unit ("m/s" when wind_speed_unit=ms),
   * or pressure velocity directly if unit contains "Pa/s" or "hPa/s".
   */
  function convertApiVerticalVelocityToOmegaPaS(rawVal, unitStr, pHpa, tempC) {
    if (rawVal === null || rawVal === undefined || isNaN(rawVal)) return 0;
    var u = String(unitStr || 'm/s').toLowerCase();
    if (u.indexOf('hpa/s') >= 0) return rawVal * 100.0;
    if (u.indexOf('pa/s') >= 0) return rawVal;

    var wMetersSec = rawVal;
    if (u.indexOf('km/h') >= 0) wMetersSec = rawVal / 3.6;
    else if (u.indexOf('mph') >= 0) wMetersSec = rawVal * 0.44704;
    else if (u.indexOf('kn') >= 0 || u.indexOf('kt') >= 0) wMetersSec = rawVal * 0.514444;

    var pPa = pHpa * 100.0;
    var tK = Math.max(180, tempC + 273.15);
    var omega = -((pPa * GRAV) / (RD * tK)) * wMetersSec;
    return Math.max(-25, Math.min(25, omega));
  }

  function specificHumidityFromTd(tdC, pHpa) {
    var e = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
    return (0.622 * e) / Math.max(10, pHpa - 0.378 * e);
  }

  // --- 1. PERMANENT DEM TERRAIN ELEVATION & HYPSOMETRIC SURFACE PRESSURE ---
  function analyticalOrographyMeters(lat, lon) {
    function gauss2D(lat0, lon0, sLat, sLon, peakM) {
      var d1 = (lat - lat0) / sLat;
      var d2 = (lon - lon0) / sLon;
      var r2 = d1 * d1 + d2 * d2;
      return r2 > 12 ? 0 : peakM * Math.exp(-0.5 * r2);
    }
    if (lon < -130 && lat < 52) return 0;
    if (lon > -74 && lat > 12 && lat < 35) return 0;
    var h = 0;
    h = Math.max(h, gauss2D(39.2, -106.5, 4.8, 3.6, 2650));
    h = Math.max(h, gauss2D(35.6, -110.8, 2.8, 3.4, 1950));
    h = Math.max(h, gauss2D(37.2, -118.8, 3.0, 1.4, 2100));
    h = Math.max(h, gauss2D(44.5, -110.5, 4.5, 3.5, 2150));
    h = Math.max(h, gauss2D(52.5, -117.5, 4.5, 3.2, 1850));
    h = Math.max(h, gauss2D(23.5, -103.5, 5.2, 2.8, 1950));
    h = Math.max(h, gauss2D(-4.0, -77.5, 6.5, 2.2, 2400));
    h = Math.max(h, gauss2D(36.5, -81.5, 3.5, 2.0, 750));
    return h < 25 ? 0 : h;
  }

  async function loadBasinElevationGrid(minLat, maxLat, minLon, maxLon, nLat, nLon, endpoint) {
    var numPts = nLat * nLon;
    var dLat = (maxLat - minLat) / (nLat - 1);
    var dLon = (maxLon - minLon) / (nLon - 1);
    var cacheKey = 'https://model-tracers.local/dem-v1/' +
      [nLat, nLon, minLat, maxLat, minLon, maxLon].join('_') + '.json';

    if (global.caches) {
      try {
        var cache = await caches.open(DEM_CACHE_NAME);
        var hit = await cache.match(cacheKey);
        if (hit) {
          var arr = await hit.json();
          if (Array.isArray(arr) && arr.length === numPts) {
            return new Float32Array(arr);
          }
        }
      } catch (e) { /* ignore */ }
    }

    var fallback = new Float32Array(numPts);
    var reqLats = [], reqLons = [];
    for (var r = 0; r < nLat; r++) {
      var lat = minLat + r * dLat;
      for (var c = 0; c < nLon; c++) {
        var lon = minLon + c * dLon;
        fallback[r * nLon + c] = analyticalOrographyMeters(lat, lon);
        reqLats.push(lat.toFixed(2));
        reqLons.push(lon.toFixed(2));
      }
    }

    if (!endpoint) return fallback;

    try {
      var chunkSize = 90;
      var urls = [];
      for (var k = 0; k < numPts; k += chunkSize) {
        urls.push(
          endpoint + '?latitude=' + reqLats.slice(k, k + chunkSize).join(',') +
          '&longitude=' + reqLons.slice(k, k + chunkSize).join(',')
        );
      }

      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 3000);
      var responses = await Promise.all(urls.map(function (u) {
        return fetch(u, { signal: ctrl.signal }).then(function (r) {
          if (!r.ok) throw new Error('DEM HTTP ' + r.status);
          return r.json();
        });
      }));
      clearTimeout(timer);

      var flatElev = [];
      responses.forEach(function (obj) {
        if (obj && Array.isArray(obj.elevation)) flatElev = flatElev.concat(obj.elevation);
      });

      if (flatElev.length === numPts) {
        var dem = new Float32Array(numPts);
        var cleanJson = new Array(numPts);
        for (var m = 0; m < numPts; m++) {
          var ev = (typeof flatElev[m] === 'number' && isFinite(flatElev[m])) ? Math.max(0, flatElev[m]) : 0;
          dem[m] = ev;
          cleanJson[m] = Math.round(ev);
        }
        if (global.caches) {
          try {
            var cWrite = await caches.open(DEM_CACHE_NAME);
            await cWrite.put(cacheKey, new Response(JSON.stringify(cleanJson), {
              headers: { 'Content-Type': 'application/json' }
            }));
          } catch (e) { /* ignore */ }
        }
        return dem;
      }
    } catch (e) { /* fallback */ }
    return fallback;
  }

  function computeSurfacePressureHpa(mslpHpa, temp2mC, elevMeters) {
    if (!elevMeters || elevMeters <= 2) return mslpHpa;
    var tK = (temp2mC !== null && temp2mC !== undefined ? temp2mC : 15) + 273.15;
    var lapseTerm = 0.0065 * elevMeters;
    var ratio = 1 - (lapseTerm / Math.max(210, tK + lapseTerm));
    return Math.max(520, mslpHpa * Math.pow(Math.max(0.5, ratio), 5.25588));
  }

  // --- 2. KINEMATIC CONTINUITY VERTICAL MOTION WITH O'BRIEN (1970) ADJUSTMENT ---
  /**
   * Computes kinematic vertical velocity omegaKin (Pa/s) strictly via spherical mass continuity
   * + exact surface kinematic boundary condition + O'Brien (1970) 150 hPa mass-balance adjustment
   * (zero dry-isentropic theta blending). Also populates 10m surface omegaModel boundary values
   * when native pressure-level omegaModel is present on upper levels.
   */
  function synthesizeColumnOmega(col) {
    var lvls = col.levels;
    var K = lvls.length;
    var pHpaArr = lvls.map(function (l) { return LEVEL_PRESSURE_HPA[l] || 700; });
    var pPa = pHpaArr.map(function (p) { return p * 100; });

    var ref = col.byLevel['700hPa'] || col.byLevel[lvls[0]];
    var sfcDs = col.byLevel['10m'] || ref;
    var nLat = ref.nLat, nLon = ref.nLon, numT = ref.times.length;
    var numPts = nLat * nLon;
    var totalLen = numPts * numT;
    var elevGrid = col.elevM;

    var pSurfArr = new Float32Array(totalLen);
    var mslpArr = sfcDs.fields.mslp;
    var t2mArr = sfcDs.fields.temp;
    for (var idx = 0; idx < numPts; idx++) {
      var zM = elevGrid ? elevGrid[idx] : 0;
      var b0 = idx * numT;
      for (var t0 = 0; t0 < numT; t0++) {
        pSurfArr[b0 + t0] = computeSurfacePressureHpa(mslpArr[b0 + t0], t2mArr[b0 + t0], zM);
      }
    }
    col.pSurfArr = pSurfArr;

    var dyMeters = ref.dLat * (Math.PI / 180) * EARTH_R;
    var deg2rad = Math.PI / 180;

    var omegasKin = [];
    for (var k = 0; k < K; k++) {
      omegasKin.push(new Float32Array(totalLen));
    }

    var divCol = new Float32Array(K);
    var rawW = new Float32Array(K);
    var pTopPa = 15000; // 150 hPa O'Brien (1970) upper boundary

    for (var r = 0; r < nLat; r++) {
      var latRad = (ref.minLat + r * ref.dLat) * deg2rad;
      var cosLat = Math.max(0.18, Math.cos(latRad));
      var tanLat = Math.sin(latRad) / cosLat;
      var dxMeters = ref.dLon * deg2rad * EARTH_R * cosLat;

      var rM = r > 0 ? r - 1 : 0;
      var rP = r < nLat - 1 ? r + 1 : nLat - 1;
      var invDy = 1 / ((rP - rM) * dyMeters || dyMeters);

      for (var c = 0; c < nLon; c++) {
        var cM = c > 0 ? c - 1 : 0;
        var cP = c < nLon - 1 ? c + 1 : nLon - 1;
        var invDx = 1 / ((cP - cM) * dxMeters || dxMeters);

        var idxCenter = (r * nLon + c) * numT;
        var idxW = (r * nLon + cM) * numT;
        var idxE = (r * nLon + cP) * numT;
        var idxS = (rM * nLon + c) * numT;
        var idxN = (rP * nLon + c) * numT;

        for (var t = 0; t < numT; t++) {
          var tPrev = t > 0 ? t - 1 : 0;
          var tNext = t < numT - 1 ? t + 1 : numT - 1;
          var dtSecActual = Math.max(3600, ref.times[tNext] - ref.times[tPrev]);
          var invDt = 1 / dtSecActual;

          var pSfcPa = pSurfArr[idxCenter + t] * 100;

          var dpSfcDt = (pSurfArr[idxCenter + tNext] - pSurfArr[idxCenter + tPrev]) * 100 * invDt;
          var u10 = sfcDs.fields.u[idxCenter + t];
          var v10 = sfcDs.fields.v[idxCenter + t];
          var dpSfcDx = (pSurfArr[idxE + t] - pSurfArr[idxW + t]) * 100 * invDx;
          var dpSfcDy = (pSurfArr[idxN + t] - pSurfArr[idxS + t]) * 100 * invDy;
          var omegaSfc = dpSfcDt + u10 * dpSfcDx + v10 * dpSfcDy;

          for (var m = 0; m < K; m++) {
            var ds = col.byLevel[lvls[m]];
            var uArr = ds.fields.u, vArr = ds.fields.v;
            var dudx = (uArr[idxE + t] - uArr[idxW + t]) * invDx;
            var dvdy = (vArr[idxN + t] - vArr[idxS + t]) * invDy;
            var metric = (vArr[idxCenter + t] * tanLat) / EARTH_R;
            divCol[m] = dudx + dvdy - metric;
          }

          rawW[0] = omegaSfc;
          for (var k2 = 1; k2 < K; k2++) {
            if (pPa[k2] >= pSfcPa) {
              rawW[k2] = omegaSfc;
            } else {
              var pBotEff = Math.min(pSfcPa, pPa[k2 - 1]);
              var dp = pPa[k2] - pBotEff;
              var avgDiv = 0.5 * (divCol[k2] + divCol[k2 - 1]);
              rawW[k2] = rawW[k2 - 1] - avgDiv * dp;
            }
          }

          var dpTop = pTopPa - pPa[K - 1];
          var rawWTop = rawW[K - 1] - (0.5 * divCol[K - 1]) * dpTop;
          var denom = Math.max(1e8, (pSfcPa - pTopPa) * (pSfcPa - pTopPa));

          for (var k3 = 0; k3 < K; k3++) {
            var wCorr;
            if (k3 === 0 || pPa[k3] >= pSfcPa) {
              wCorr = omegaSfc;
            } else {
              var weight = ((pSfcPa - pPa[k3]) * (pSfcPa - pPa[k3])) / denom;
              wCorr = rawW[k3] - rawWTop * weight;
            }
            omegasKin[k3][idxCenter + t] = wCorr;
          }
        }
      }
    }

    var anyNativeUpperOmega = false;
    for (var ku = 1; ku < K; ku++) {
      if (col.byLevel[lvls[ku]].omegaModel) {
        anyNativeUpperOmega = true;
        break;
      }
    }

    for (var kf = 0; kf < K; kf++) {
      var lvName = lvls[kf];
      var dObj = col.byLevel[lvName];
      dObj.omegaKin = omegasKin[kf];
      // Surface 10m level inherits exact terrain lower-boundary omegaSfc for model-omega vertical interpolation
      if (lvName === '10m' && anyNativeUpperOmega && !dObj.omegaModel) {
        dObj.omegaModel = omegasKin[0];
      }
      var defaultOmega = (anyNativeUpperOmega && dObj.omegaModel) ? dObj.omegaModel : dObj.omegaKin;
      dObj.omega = defaultOmega;
      dObj.fields.omega = defaultOmega;
    }

    col.hasModelOmega = anyNativeUpperOmega;
    col.has3DOmega = true;
  }

  // --- 3. PER-FILE INCREMENTAL CACHESTORAGE + MTR2 DECODER ---
  function unpackMtr2Buffer(buf) {
    var dv = new DataView(buf);
    if (buf.byteLength < 16 ||
        dv.getUint8(0) !== 0x4d || dv.getUint8(1) !== 0x54 ||
        dv.getUint8(2) !== 0x52 || dv.getUint8(3) !== 0x32) {
      throw new Error('Invalid MTR2 binary header.');
    }
    var hdrLen = dv.getUint32(4, true);
    var hdrJson = new TextDecoder().decode(new Uint8Array(buf, 8, hdrLen));
    var meta = JSON.parse(hdrJson);
    var payloadOffset = Math.ceil((8 + hdrLen) / 4) * 4;

    var totalLen = meta.nLat * meta.nLon * meta.times.length;
    var fields = {};
    var cursor = payloadOffset;

    for (var f = 0; f < meta.fields.length; f++) {
      var def = meta.fields[f];
      var out = new Float32Array(totalLen);
      var invScale = 1 / (def.scale || 1);
      var offset = def.offset || 0;
      for (var i = 0; i < totalLen; i++) {
        out[i] = offset + dv.getInt16(cursor, true) * invScale;
        cursor += 2;
      }
      fields[def.key] = out;
    }
    return { meta: meta, fields: fields };
  }

  async function fetchMtr2FileIncremental(staticDir, modelId, cycleTag, omegaVerTag, fname, bustHttpCache) {
    var cacheUrl = 'https://model-tracers.local/mtr2/' + modelId + '/' + cycleTag + '_' + omegaVerTag + '/' + fname;
    if (!bustHttpCache && global.caches) {
      try {
        var cache = await caches.open(MTR2_FILE_CACHE_NAME);
        var hit = await cache.match(cacheUrl);
        if (hit) return await hit.arrayBuffer();
      } catch (e) { /* ignore */ }
    }

    var q = bustHttpCache ? ('?t=' + Date.now()) : '';
    var res = await fetch(staticDir + '/' + fname + q);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' loading ' + fname);
    var buf = await res.arrayBuffer();

    if (global.caches && buf.byteLength > 1024) {
      try {
        var cWrite = await caches.open(MTR2_FILE_CACHE_NAME);
        await cWrite.put(cacheUrl, new Response(buf.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' }
        }));
      } catch (e) { /* ignore quota */ }
    }
    return buf;
  }

  async function pruneStaleMtr2Cache(modelId, activeCycleVer) {
    if (!global.caches) return;
    try {
      var cache = await caches.open(MTR2_FILE_CACHE_NAME);
      var keys = await cache.keys();
      var keepPrefix = 'https://model-tracers.local/mtr2/' + modelId + '/' + activeCycleVer + '/';
      var modelPrefix = 'https://model-tracers.local/mtr2/' + modelId + '/';
      keys.forEach(function (req) {
        if (req.url.indexOf(modelPrefix) === 0 && req.url.indexOf(keepPrefix) !== 0) {
          cache.delete(req);
        }
      });
    } catch (e) { /* ignore */ }
  }

  function synthesizeSurfaceHeightDam(pSurfArr, elevGrid) {
    var n = pSurfArr.length;
    var out = new Float32Array(n);
    var numPts = elevGrid ? elevGrid.length : 0;
    var numT = numPts > 0 ? Math.round(n / numPts) : 1;
    for (var i = 0; i < n; i++) {
      var ptIdx = numT > 0 ? Math.floor(i / numT) : 0;
      var zM = (elevGrid && ptIdx < numPts) ? elevGrid[ptIdx] : 15;
      out[i] = Math.max(1, (zM + 10) * 0.1);
    }
    return out;
  }

  function interpolateSyntheticLevelDataset(colBundle, targetLevel) {
    var targetP = LEVEL_PRESSURE_HPA[targetLevel];
    if (!targetP) return null;
    var lvls = colBundle.levels;
    var lowerLv = lvls[0], upperLv = lvls[lvls.length - 1];
    for (var i = 0; i < lvls.length - 1; i++) {
      var p0 = LEVEL_PRESSURE_HPA[lvls[i]], p1 = LEVEL_PRESSURE_HPA[lvls[i + 1]];
      if (targetP <= p0 && targetP >= p1) {
        lowerLv = lvls[i];
        upperLv = lvls[i + 1];
        break;
      }
    }
    var ds0 = colBundle.byLevel[lowerLv], ds1 = colBundle.byLevel[upperLv];
    var lp0 = Math.log(LEVEL_PRESSURE_HPA[lowerLv]);
    var lp1 = Math.log(LEVEL_PRESSURE_HPA[upperLv]);
    var w = (lp0 - Math.log(targetP)) / ((lp0 - lp1) || 1e-6);

    var n = ds0.fields.u.length;
    function blendArr(a, b) {
      var out = new Float32Array(n);
      for (var k = 0; k < n; k++) out[k] = (1 - w) * a[k] + w * b[k];
      return out;
    }

    var gh0 = lowerLv === '10m' ? ds0.zPhysDam : ds0.fields.gh;
    var gh1 = ds1.fields.gh;
    var ghSynth = blendArr(gh0, gh1);
    var wKinSynth = blendArr(ds0.omegaKin, ds1.omegaKin);
    var wModSynth = (ds0.omegaModel && ds1.omegaModel) ? blendArr(ds0.omegaModel, ds1.omegaModel) : null;

    var synth = attachUnifiedFields({
      modelId: ds0.modelId,
      modelName: ds0.modelName,
      cycleTag: ds0.cycleTag,
      sourceType: ds0.sourceType,
      fromCache: true,
      domainLabel: ds0.domainLabel,
      minLat: ds0.minLat, maxLat: ds0.maxLat, minLon: ds0.minLon, maxLon: ds0.maxLon,
      dLat: ds0.dLat, dLon: ds0.dLon, nLat: ds0.nLat, nLon: ds0.nLon,
      level: targetLevel,
      ghLevel: targetLevel,
      zPhysDam: ghSynth,
      omegaKin: wKinSynth,
      omegaModel: wModSynth,
      hasPwat: ds0.hasPwat,
      hasCape: ds0.hasCape,
      hasModelOmega: Boolean(wModSynth),
      times: ds0.times,
      column3D: colBundle,
      fields: {
        u: blendArr(ds0.fields.u, ds1.fields.u),
        v: blendArr(ds0.fields.v, ds1.fields.v),
        gh: ghSynth,
        temp: blendArr(ds0.fields.temp, ds1.fields.temp),
        td: blendArr(ds0.fields.td, ds1.fields.td),
        rh: blendArr(ds0.fields.rh, ds1.fields.rh),
        omega: wModSynth || wKinSynth,
        mslp: ds0.fields.mslp,
        prcp: ds0.fields.prcp,
        pwat: ds0.fields.pwat,
        cape: ds0.fields.cape
      }
    });
    return synth;
  }

  async function tryLoadStaticPagesColumn(modelCfg, activeLevel, bustHttpCache, onLog) {
    var dirs = modelCfg.staticDataDirs || [];
    for (var dIdx = 0; dIdx < dirs.length; dIdx++) {
      var dirPath = dirs[dIdx];
      try {
        var manRes = await fetch(dirPath + '/manifest.json?t=' + Date.now(), { cache: 'no-cache' });
        if (!manRes.ok) continue;
        var manifest = await manRes.json();
        if (!manifest || manifest.format !== 'MTR2' || !manifest.levelFiles) continue;
        if (manifest.modelId && manifest.modelId !== modelCfg.id) continue;

        var availLvls = ALL_LEVELS.filter(function (l) { return Boolean(manifest.levelFiles[l]); });
        if (!availLvls.length) continue;

        var omegaVerTag = manifest.hasModelOmega ? 'mOmega1' : 'mOmega0';
        var colKey = modelCfg.id + '_' + manifest.cycleTag + '_' + availLvls.length + '_' + omegaVerTag;
        if (!bustHttpCache && loadedColumns[colKey]) {
          var existingCol = loadedColumns[colKey];
          return existingCol.byLevel[activeLevel] || interpolateSyntheticLevelDataset(existingCol, activeLevel);
        }

        var sfcPromise = fetchMtr2FileIncremental(
          dirPath, modelCfg.id, manifest.cycleTag, omegaVerTag, manifest.surfaceFile, bustHttpCache
        );
        var lvlPromises = availLvls.map(function (lvl) {
          return fetchMtr2FileIncremental(
            dirPath, modelCfg.id, manifest.cycleTag, omegaVerTag, manifest.levelFiles[lvl], bustHttpCache
          );
        });

        var preset = MOISTURE_BASIN_PRESET;
        var demPromise = loadBasinElevationGrid(
          preset.minLat, preset.maxLat, preset.minLon, preset.maxLon,
          manifest.nLat || preset.nLat, manifest.nLon || preset.nLon,
          modelCfg.elevationEndpoint
        );

        var allResults = await Promise.all([sfcPromise, demPromise].concat(lvlPromises));
        var sfcDecoded = unpackMtr2Buffer(allResults[0]);
        var elevGrid = allResults[1];
        var hasPwat = sfcDecoded.meta.hasPwat !== false && Boolean(sfcDecoded.fields.pwat);
        var hasCape = Boolean(sfcDecoded.fields.cape);
        var totalLen = sfcDecoded.fields.mslp.length;
        var capeArr = hasCape ? sfcDecoded.fields.cape : new Float32Array(totalLen);
        var pwatArr = hasPwat ? sfcDecoded.fields.pwat : new Float32Array(totalLen);

        var byLevel = {};
        for (var i = 0; i < availLvls.length; i++) {
          var lvlName = availLvls[i];
          var dec = unpackMtr2Buffer(allResults[i + 2]);
          var m = dec.meta;

          var zPhysDam = (lvlName === '10m')
            ? synthesizeSurfaceHeightDam(sfcDecoded.fields.mslp, elevGrid)
            : dec.fields.gh;

          var nativeOmegaArr = dec.fields.omega || null;

          var combinedFields = Object.assign({}, dec.fields, {
            mslp: sfcDecoded.fields.mslp,
            prcp: sfcDecoded.fields.prcp,
            pwat: pwatArr,
            cape: capeArr
          });

          byLevel[lvlName] = attachUnifiedFields({
            modelId: modelCfg.id,
            modelName: modelCfg.name,
            cycleTag: manifest.cycleTag,
            sourceType: 'pages-cache',
            fromCache: true,
            domainLabel: m.domainLabel || MOISTURE_BASIN_PRESET.label,
            minLat: m.minLat, maxLat: m.maxLat, minLon: m.minLon, maxLon: m.maxLon,
            dLat: m.dLat, dLon: m.dLon, nLat: m.nLat, nLon: m.nLon,
            level: lvlName,
            ghLevel: m.ghLevel || (lvlName === '10m' ? '500hPa' : lvlName),
            zPhysDam: zPhysDam,
            omegaModel: nativeOmegaArr,
            hasPwat: hasPwat,
            hasCape: hasCape,
            times: m.times,
            fields: combinedFields
          });
        }

        // Synthesize CAPE or PWAT in-memory if an older/partial snapshot omitted either
        if (!hasCape && byLevel['850hPa'] && byLevel['500hPa']) {
          var t850 = byLevel['850hPa'].fields.temp, td850 = byLevel['850hPa'].fields.td;
          var t500 = byLevel['500hPa'].fields.temp;
          for (var cIdx = 0; cIdx < totalLen; cIdx++) {
            var lapse = (t850[cIdx] - t500[cIdx]) - 23.0;
            var moist = Math.max(0, td850[cIdx] - 4.0);
            capeArr[cIdx] = (lapse > 0 && moist > 0) ? Math.min(3500, lapse * moist * 26) : 0;
          }
          hasCape = true;
        }

        if (!hasPwat && byLevel['850hPa'] && byLevel['700hPa'] && byLevel['500hPa']) {
          for (var pIdx = 0; pIdx < totalLen; pIdx++) {
            var colW = 0;
            for (var kl = 0; kl < availLvls.length - 1; kl++) {
              var p0 = kl === 0 ? Math.max(935, sfcDecoded.fields.mslp[pIdx]) : LEVEL_PRESSURE_HPA[availLvls[kl]];
              var p1 = LEVEL_PRESSURE_HPA[availLvls[kl + 1]];
              if (p0 <= p1) continue;
              var q0 = specificHumidityFromTd(byLevel[availLvls[kl]].fields.td[pIdx], p0);
              var q1 = specificHumidityFromTd(byLevel[availLvls[kl + 1]].fields.td[pIdx], p1);
              colW += (0.5 * (q0 + q1) * ((p0 - p1) * 100.0)) / GRAV;
            }
            pwatArr[pIdx] = Math.max(0, Math.min(95, colW));
          }
          hasPwat = true;
          Object.keys(byLevel).forEach(function (lk) { byLevel[lk].hasPwat = true; });
        }

        var colBundle = {
          modelId: modelCfg.id,
          cycleTag: manifest.cycleTag,
          levels: availLvls,
          logPAnchors: availLvls.map(function (l) { return Math.log(LEVEL_PRESSURE_HPA[l]); }),
          elevM: elevGrid,
          byLevel: byLevel
        };
        synthesizeColumnOmega(colBundle);

        Object.keys(byLevel).forEach(function (k) {
          byLevel[k].column3D = colBundle;
          byLevel[k].hasModelOmega = colBundle.hasModelOmega;
        });
        loadedColumns[colKey] = colBundle;
        pruneStaleMtr2Cache(modelCfg.id, manifest.cycleTag + '_' + omegaVerTag);

        if (onLog) {
          onLog(
            'Loaded ' + modelCfg.name + ' ' + availLvls.length + '-level column (Run ' + manifest.cycleTag +
            ', modelOmega=' + colBundle.hasModelOmega + ').',
            'log-ok'
          );
        }
        return byLevel[activeLevel] || interpolateSyntheticLevelDataset(colBundle, activeLevel);
      } catch (e) {
        /* try next candidate static path */
      }
    }
    return null;
  }

  // --- 4. CAPPED NON-STALLING LIVE FALLBACK (SUPPORTS GFS & ECMWF) ---
  async function fetchJsonCapped(url, maxRetries, onLog) {
    var attempt = 0;
    while (attempt <= maxRetries) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 18000);
      try {
        var res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);

        if (res.status === 429) {
          var retryHeader = parseFloat(res.headers.get('Retry-After'));
          if ((!isNaN(retryHeader) && retryHeader > 8) || attempt >= maxRetries) {
            var quotaErr = new Error('Open-Meteo rate limit active. Pre-built Pages cache refreshes automatically via GitHub Actions.');
            quotaErr.status = 429;
            quotaErr.isRateLimit = true;
            throw quotaErr;
          }
          var waitMs = Math.min(MAX_CLIENT_RETRY_WAIT_MS, 2200 * (attempt + 1));
          if (onLog) onLog('HTTP 429 — retrying in ' + (waitMs / 1000).toFixed(1) + 's...');
          await sleep(waitMs);
          attempt++;
          continue;
        }
        if (!res.ok) {
          var txt = await res.text();
          var httpErr = new Error('HTTP ' + res.status + ': ' + txt.slice(0, 120));
          httpErr.status = res.status;
          throw httpErr;
        }
        return await res.json();
      } catch (err) {
        clearTimeout(timer);
        if (err && (err.isRateLimit || err.status === 400)) throw err;
        if (attempt >= maxRetries) throw err;
        await sleep(1200 * (attempt + 1));
        attempt++;
      }
    }
  }

  async function filterSupportedLiveVars(modelCfg, candidateVars) {
    var probeUrl = modelCfg.endpoint + '?latitude=35.2&longitude=-111.6&hourly=' +
      candidateVars.join(',') + '&wind_speed_unit=ms&timeformat=unixtime&forecast_days=1&timezone=GMT';
    try {
      var res = await fetch(probeUrl);
      if (res.ok) return candidateVars;
    } catch (e) {
      return candidateVars;
    }
    var optRegexes = [/^total_column_integrated_water_vapour$/, /^cape$/, /^vertical_velocity_/];
    var cur = candidateVars.slice();
    for (var i = 0; i < optRegexes.length; i++) {
      var pat = optRegexes[i];
      var nextList = cur.filter(function (v) { return !pat.test(v); });
      if (nextList.length === cur.length) continue;
      cur = nextList;
      try {
        var r2 = await fetch(
          modelCfg.endpoint + '?latitude=35.2&longitude=-111.6&hourly=' +
          cur.join(',') + '&wind_speed_unit=ms&timeformat=unixtime&forecast_days=1&timezone=GMT'
        );
        if (r2.ok) return cur;
      } catch (e2) { /* continue */ }
    }
    return cur;
  }

  async function fetchSequentialBatches(urls, staggerMs, onProgress, onLog) {
    var results = new Array(urls.length);
    for (var i = 0; i < urls.length; i++) {
      if (i > 0) await sleep(staggerMs);
      results[i] = await fetchJsonCapped(urls[i], 1, onLog);
      if (onProgress) onProgress(i + 1, urls.length);
    }
    return results;
  }

  // --- 5. 1:50m NATURAL EARTH VECTOR BASEMAP LOADER ---
  function simplifyRing(ring, tol, closePoly) {
    var out = [];
    var prevLat = -999, prevLon = -999;
    var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;

    for (var i = 0; i < ring.length; i++) {
      var lon = Math.round(ring[i][0] * 100) / 100;
      var lat = Math.round(ring[i][1] * 100) / 100;
      var isEnd = (i === 0 || i === ring.length - 1);
      if (!isEnd && Math.abs(lat - prevLat) < tol && Math.abs(lon - prevLon) < tol) continue;
      out.push(lat, lon);
      prevLat = lat; prevLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    if (out.length < (closePoly ? 6 : 4)) return null;
    return [
      Math.round(minLat * 10) / 10,
      Math.round(maxLat * 10) / 10,
      Math.round(minLon * 10) / 10,
      Math.round(maxLon * 10) / 10,
      out
    ];
  }

  function extractPolys(gj, tol) {
    if (!gj || !gj.features) return [];
    var polys = [];
    gj.features.forEach(function (f) {
      if (!f.geometry) return;
      var g = f.geometry;
      var list = g.type === 'Polygon' ? [g.coordinates] :
                 g.type === 'MultiPolygon' ? g.coordinates : [];
      list.forEach(function (rings) {
        if (!rings || !rings[0]) return;
        var s = simplifyRing(rings[0], tol, true);
        if (s) polys.push(s);
      });
    });
    return polys;
  }

  function extractLines(gj, tol) {
    if (!gj || !gj.features) return [];
    var lines = [];
    gj.features.forEach(function (f) {
      if (!f.geometry) return;
      var g = f.geometry;
      var list = g.type === 'LineString' ? [g.coordinates] :
                 g.type === 'MultiLineString' ? g.coordinates : [];
      list.forEach(function (ring) {
        var s = simplifyRing(ring, tol, false);
        if (s) lines.push(s);
      });
    });
    return lines;
  }

  async function loadNaturalEarthBasemap(onLog) {
    if (global.caches) {
      try {
        var cache = await caches.open(BASEMAP_CACHE_NAME);
        var hit = await cache.match(BASEMAP_CACHE_KEY);
        if (hit) return await hit.json();
      } catch (e) { /* ignore */ }
    }

    var base = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
    var files = [
      'ne_50m_land.geojson',
      'ne_50m_lakes.geojson',
      'ne_50m_rivers_lake_centerlines.geojson',
      'ne_50m_coastline.geojson',
      'ne_50m_admin_0_boundary_lines_land.geojson',
      'ne_50m_admin_1_states_provinces_lines.geojson'
    ];

    var rawGeoJsons = await Promise.all(files.map(function (fname) {
      return fetchJsonCapped(base + fname, 1, onLog).catch(function () { return null; });
    }));

    var compiled = {
      land: extractPolys(rawGeoJsons[0], 0.05),
      lakes: extractPolys(rawGeoJsons[1], 0.04),
      rivers: extractLines(rawGeoJsons[2], 0.05),
      coast: extractLines(rawGeoJsons[3], 0.03),
      borders: extractLines(rawGeoJsons[4], 0.03),
      states: extractLines(rawGeoJsons[5], 0.025)
    };

    if (compiled.coast.length && global.caches) {
      try {
        var cacheWrite = await caches.open(BASEMAP_CACHE_NAME);
        await cacheWrite.put(
          BASEMAP_CACHE_KEY,
          new Response(JSON.stringify(compiled), { headers: { 'Content-Type': 'application/json' } })
        );
      } catch (e) { /* ignore */ }
    }
    return compiled;
  }

  // --- 6. MULTI-MODEL DOMAIN & 8-LEVEL 3D COLUMN FETCHER ---
  function safeVal(arr, t, fallback) {
    if (!arr) return fallback;
    if (arr[t] !== null && arr[t] !== undefined && !isNaN(arr[t])) return arr[t];
    for (var d = 1; d <= 6; d++) {
      if (t - d >= 0 && arr[t - d] !== null && arr[t - d] !== undefined && !isNaN(arr[t - d])) return arr[t - d];
      if (t + d < arr.length && arr[t + d] !== null && arr[t + d] !== undefined && !isNaN(arr[t + d])) return arr[t + d];
    }
    return fallback;
  }

  async function fetchModelDomain(opts, onLog, onProgress) {
    var modelCfg = MODEL_REGISTRY[opts.modelId] || MODEL_REGISTRY.gfs;
    var level = opts.level || '700hPa';
    var forceRefresh = !!opts.forceRefresh;

    var pagesColLevel = await tryLoadStaticPagesColumn(modelCfg, level, forceRefresh, onLog);
    if (pagesColLevel) return pagesColLevel;

    var latestCycleTag = await resolveLatestModelCycle(modelCfg);
    var colKey = modelCfg.id + '_' + latestCycleTag + '_live';
    if (!forceRefresh && loadedColumns[colKey]) {
      var liveCol = loadedColumns[colKey];
      return liveCol.byLevel[level] || interpolateSyntheticLevelDataset(liveCol, level);
    }

    var minLat = MOISTURE_BASIN_PRESET.minLat, maxLat = MOISTURE_BASIN_PRESET.maxLat;
    var minLon = MOISTURE_BASIN_PRESET.minLon, maxLon = MOISTURE_BASIN_PRESET.maxLon;
    var nLat = MOISTURE_BASIN_PRESET.liveFallbackNLat;
    var nLon = MOISTURE_BASIN_PRESET.liveFallbackNLon;
    var dLat = (maxLat - minLat) / (nLat - 1);
    var dLon = (maxLon - minLon) / (nLon - 1);

    var reqLats = [], reqLons = [];
    for (var r = 0; r < nLat; r++) {
      var latStr = (minLat + r * dLat).toFixed(2);
      for (var c = 0; c < nLon; c++) {
        reqLats.push(latStr);
        reqLons.push((minLon + c * dLon).toFixed(2));
      }
    }

    var liveLvls = ALL_LEVELS.slice();
    var candidateVars = [
      'pressure_msl', 'precipitation', 'total_column_integrated_water_vapour', 'cape',
      'wind_speed_10m', 'wind_direction_10m', 'temperature_2m', 'relative_humidity_2m', 'dew_point_2m'
    ];
    for (var vl = 1; vl < liveLvls.length; vl++) {
      var lTag = liveLvls[vl];
      candidateVars.push(
        'wind_speed_' + lTag, 'wind_direction_' + lTag,
        'geopotential_height_' + lTag, 'temperature_' + lTag,
        'relative_humidity_' + lTag, 'vertical_velocity_' + lTag
      );
    }

    var varList = await filterSupportedLiveVars(modelCfg, candidateVars);

    var batchSize = 45;
    var urls = [];
    for (var k = 0; k < reqLats.length; k += batchSize) {
      urls.push(
        modelCfg.endpoint + '?latitude=' + reqLats.slice(k, k + batchSize).join(',') +
        '&longitude=' + reqLons.slice(k, k + batchSize).join(',') +
        '&hourly=' + varList.join(',') +
        '&wind_speed_unit=ms&timeformat=unixtime' +
        '&past_days=' + modelCfg.pastDays +
        '&forecast_days=' + modelCfg.forecastDays +
        '&timezone=GMT'
      );
    }

    var batchResults = await fetchSequentialBatches(urls, 650, onProgress, onLog);
    var flatResults = [];
    batchResults.forEach(function (res) {
      if (Array.isArray(res)) flatResults = flatResults.concat(res);
      else if (res) flatResults.push(res);
    });

    var elevGrid = new Float32Array(flatResults.length);
    for (var ei = 0; ei < flatResults.length; ei++) {
      elevGrid[ei] = (typeof flatResults[ei].elevation === 'number' && isFinite(flatResults[ei].elevation))
        ? Math.max(0, flatResults[ei].elevation)
        : 0;
    }

    var sampleUnits = flatResults[0].hourly_units || {};
    var times = flatResults[0].hourly.time;
    var numT = times.length;
    var numPts = flatResults.length;
    var totalLen = numPts * numT;
    var deg2rad = Math.PI / 180;

    var mslp = new Float32Array(totalLen);
    var prcp = new Float32Array(totalLen);
    var pwat = new Float32Array(totalLen);
    var cape = new Float32Array(totalLen);
    var nativePwat = Boolean(flatResults[0].hourly.total_column_integrated_water_vapour);
    var nativeCape = Boolean(flatResults[0].hourly.cape);
    var hasNativeVv = Boolean(flatResults[0].hourly.vertical_velocity_500hPa || flatResults[0].hourly.vertical_velocity_700hPa);

    for (var idx = 0; idx < numPts; idx++) {
      var hs = flatResults[idx].hourly;
      var b0 = idx * numT;
      var lp = 1013.2, lpw = 18, lc = 0;
      for (var t = 0; t < numT; t++) {
        lp = safeVal(hs.pressure_msl, t, lp);
        mslp[b0 + t] = lp;
        prcp[b0 + t] = Math.max(0, safeVal(hs.precipitation, t, 0));
        if (nativePwat) {
          lpw = Math.max(0, safeVal(hs.total_column_integrated_water_vapour, t, lpw));
          pwat[b0 + t] = lpw;
        }
        if (nativeCape) {
          lc = Math.max(0, safeVal(hs.cape, t, lc));
          cape[b0 + t] = lc;
        }
      }
    }

    var byLevel = {};
    for (var li = 0; li < liveLvls.length; li++) {
      var lv = liveLvls[li];
      var isSfc = (lv === '10m');
      var ghLv = isSfc ? '500hPa' : lv;
      var pHpaLv = LEVEL_PRESSURE_HPA[lv] || 700;
      var vvKey = isSfc ? null : ('vertical_velocity_' + lv);
      var vvUnit = vvKey ? (sampleUnits[vvKey] || 'm/s') : 'm/s';

      var u = new Float32Array(totalLen), v = new Float32Array(totalLen);
      var gh = new Float32Array(totalLen), temp = new Float32Array(totalLen);
      var td = new Float32Array(totalLen), rh = new Float32Array(totalLen);
      var omegaMod = (!isSfc && hasNativeVv) ? new Float32Array(totalLen) : null;

      for (var pIdx = 0; pIdx < numPts; pIdx++) {
        var h = flatResults[pIdx].hourly;
        var base = pIdx * numT;
        var ls = 0, ld = 0, lz = 5600, lt = 10, lrh = 50, lvv = 0;
        for (var ti = 0; ti < numT; ti++) {
          ls = safeVal(h['wind_speed_' + lv], ti, ls);
          ld = safeVal(h['wind_direction_' + lv], ti, ld);
          lz = safeVal(h['geopotential_height_' + ghLv], ti, lz);
          lt = safeVal(h[isSfc ? 'temperature_2m' : ('temperature_' + lv)], ti, lt);
          lrh = Math.max(1, Math.min(100, safeVal(h[isSfc ? 'relative_humidity_2m' : ('relative_humidity_' + lv)], ti, lrh)));

          var tdC;
          if (isSfc && h.dew_point_2m && h.dew_point_2m[ti] !== null && h.dew_point_2m[ti] !== undefined) {
            tdC = h.dew_point_2m[ti];
          } else {
            var gm = (17.625 * lt) / (243.04 + lt) + Math.log(lrh / 100);
            tdC = (243.04 * gm) / (17.625 - gm);
          }
          var rad = ld * deg2rad;
          var pos = base + ti;
          u[pos] = -ls * Math.sin(rad);
          v[pos] = -ls * Math.cos(rad);
          gh[pos] = lz * 0.1;
          temp[pos] = lt;
          td[pos] = tdC;
          rh[pos] = lrh;

          if (omegaMod && vvKey && h[vvKey]) {
            lvv = safeVal(h[vvKey], ti, lvv);
            omegaMod[pos] = convertApiVerticalVelocityToOmegaPaS(lvv, vvUnit, pHpaLv, lt);
          }
        }
      }

      byLevel[lv] = attachUnifiedFields({
        modelId: modelCfg.id,
        modelName: modelCfg.name,
        cycleTag: latestCycleTag,
        sourceType: 'live-fallback',
        fromCache: false,
        domainLabel: MOISTURE_BASIN_PRESET.label,
        minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon,
        dLat: dLat, dLon: dLon, nLat: nLat, nLon: nLon,
        level: lv, ghLevel: ghLv,
        zPhysDam: isSfc ? synthesizeSurfaceHeightDam(mslp, elevGrid) : gh,
        omegaModel: omegaMod,
        hasPwat: true,
        hasCape: true,
        times: times,
        fields: { u: u, v: v, gh: gh, mslp: mslp, temp: temp, td: td, rh: rh, prcp: prcp, pwat: pwat, cape: cape }
      });
    }

    if (!nativePwat) {
      for (var pi = 0; pi < totalLen; pi++) {
        var cw = 0;
        for (var kl2 = 0; kl2 < liveLvls.length - 1; kl2++) {
          var pBot = kl2 === 0 ? Math.max(935, mslp[pi]) : LEVEL_PRESSURE_HPA[liveLvls[kl2]];
          var pTop = LEVEL_PRESSURE_HPA[liveLvls[kl2 + 1]];
          if (pBot <= pTop) continue;
          var sq0 = specificHumidityFromTd(byLevel[liveLvls[kl2]].fields.td[pi], pBot);
          var sq1 = specificHumidityFromTd(byLevel[liveLvls[kl2 + 1]].fields.td[pi], pTop);
          cw += (0.5 * (sq0 + sq1) * ((pBot - pTop) * 100.0)) / GRAV;
        }
        pwat[pi] = Math.max(0, Math.min(95, cw));
      }
    }

    if (!nativeCape && byLevel['850hPa'] && byLevel['500hPa']) {
      var t8 = byLevel['850hPa'].fields.temp, td8 = byLevel['850hPa'].fields.td, t5 = byLevel['500hPa'].fields.temp;
      for (var ci = 0; ci < totalLen; ci++) {
        var lr = (t8[ci] - t5[ci]) - 23.0;
        var mo = Math.max(0, td8[ci] - 4.0);
        cape[ci] = (lr > 0 && mo > 0) ? Math.min(3500, lr * mo * 26) : 0;
      }
    }

    var colBundle = {
      modelId: modelCfg.id,
      cycleTag: latestCycleTag,
      levels: liveLvls,
      logPAnchors: liveLvls.map(function (l) { return Math.log(LEVEL_PRESSURE_HPA[l]); }),
      elevM: elevGrid,
      byLevel: byLevel
    };
    synthesizeColumnOmega(colBundle);
    Object.keys(byLevel).forEach(function (k) {
      byLevel[k].column3D = colBundle;
      byLevel[k].hasModelOmega = colBundle.hasModelOmega;
    });
    loadedColumns[colKey] = colBundle;

    return byLevel[level];
  }

  // --- 7. 2D & 8-LEVEL 3D LOG-PRESSURE INTERPOLATION ---
  function catmullRom(p0, p1, p2, p3, t, monotonic) {
    var t2 = t * t, t3 = t2 * t;
    var val = 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
    if (monotonic) {
      var lo = p1 < p2 ? p1 : p2;
      var hi = p1 > p2 ? p1 : p2;
      if (val < lo) val = lo;
      else if (val > hi) val = hi;
    }
    return val;
  }

  function bilerp2DStatic(wf, arr2D, lat, lon) {
    if (!wf || !arr2D || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return 0;
    var nLat = wf.nLat, nLon = wf.nLon;
    var fi = (lat - wf.minLat) / wf.dLat;
    var fj = (lon - wf.minLon) / wf.dLon;
    var i0 = Math.min(nLat - 2, Math.max(0, Math.floor(fi)));
    var j0 = Math.min(nLon - 2, Math.max(0, Math.floor(fj)));
    var wi = fi - i0, wj = fj - j0;
    var c00 = arr2D[i0 * nLon + j0];
    var c01 = arr2D[i0 * nLon + j0 + 1];
    var c10 = arr2D[(i0 + 1) * nLon + j0];
    var c11 = arr2D[(i0 + 1) * nLon + j0 + 1];
    return (1 - wi) * ((1 - wj) * c00 + wj * c01) + wi * ((1 - wj) * c10 + wj * c11);
  }

  function bilerpField(wf, arr, lat, lon, tFloat) {
    if (!wf || !arr || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var fi = (lat - wf.minLat) / wf.dLat;
    var fj = (lon - wf.minLon) / wf.dLon;
    var i0 = Math.min(nLat - 2, Math.max(0, Math.floor(fi)));
    var j0 = Math.min(nLon - 2, Math.max(0, Math.floor(fj)));
    var wi = fi - i0, wj = fj - j0;

    var t0 = Math.min(numT - 2, Math.max(0, Math.floor(tFloat)));
    var wt = tFloat - t0;

    function slice(t) {
      var c00 = arr[(i0 * nLon + j0) * numT + t];
      var c01 = arr[(i0 * nLon + j0 + 1) * numT + t];
      var c10 = arr[((i0 + 1) * nLon + j0) * numT + t];
      var c11 = arr[((i0 + 1) * nLon + j0 + 1) * numT + t];
      return (1 - wi) * ((1 - wj) * c00 + wj * c01) + wi * ((1 - wj) * c10 + wj * c11);
    }
    return wt === 0 ? slice(t0) : ((1 - wt) * slice(t0) + wt * slice(t0 + 1));
  }

  function bicubicField(wf, arr, lat, lon, tIdx, clampMin, clampMax, monotonic) {
    if (!wf || !arr || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var fy = (lat - wf.minLat) / wf.dLat;
    var fx = (lon - wf.minLon) / wf.dLon;

    var i1 = Math.min(nLat - 2, Math.max(0, Math.floor(fy)));
    var j1 = Math.min(nLon - 2, Math.max(0, Math.floor(fx)));
    var ty = fy - i1, tx = fx - j1;

    var i0 = Math.max(0, i1 - 1), i2 = Math.min(nLat - 1, i1 + 1), i3 = Math.min(nLat - 1, i1 + 2);
    var j0 = Math.max(0, j1 - 1), j2 = Math.min(nLon - 1, j1 + 1), j3 = Math.min(nLon - 1, j1 + 2);

    function rowEval(r) {
      var b = r * nLon;
      return catmullRom(
        arr[(b + j0) * numT + tIdx],
        arr[(b + j1) * numT + tIdx],
        arr[(b + j2) * numT + tIdx],
        arr[(b + j3) * numT + tIdx],
        tx,
        monotonic
      );
    }

    var val = catmullRom(rowEval(i0), rowEval(i1), rowEval(i2), rowEval(i3), ty, monotonic);
    if (clampMin !== undefined && clampMin !== null && val < clampMin) val = clampMin;
    if (clampMax !== undefined && clampMax !== null && val > clampMax) val = clampMax;
    return val;
  }

  function diagnoseColumnFreezingPressure(col, sfcDs, lat, lon, tFloat, pSurf) {
    if (!col) return NaN;
    var lvls = col.levels;
    var K = lvls.length;
    var pProf = new Array(K);
    var tProf = new Array(K);

    pProf[0] = pSurf;
    tProf[0] = bilerpField(sfcDs, sfcDs.fields.temp, lat, lon, tFloat);

    for (var k = 1; k < K; k++) {
      pProf[k] = LEVEL_PRESSURE_HPA[lvls[k]];
      var dsk = col.byLevel[lvls[k]];
      tProf[k] = bilerpField(dsk, dsk.fields.temp, lat, lon, tFloat);
    }

    for (var m = K - 1; m >= 1; m--) {
      var pHigh = pProf[m];
      var tHigh = tProf[m];
      var pLow = Math.min(pSurf, pProf[m - 1]);
      if (pHigh >= pSurf) continue;
      var tLow = (m - 1 === 0 || pProf[m - 1] >= pSurf) ? tProf[0] : tProf[m - 1];

      if (tHigh <= 0 && tLow >= 0) {
        var frac = (0 - tHigh) / ((tLow - tHigh) || 1e-5);
        var lnP = Math.log(pHigh) + frac * (Math.log(pLow) - Math.log(pHigh));
        return Math.exp(lnP);
      }
    }

    if (tProf[0] <= 0) return pSurf;
    return NaN;
  }

  function resolveLevelOmegaArray(ds, useModelOmega) {
    if (useModelOmega && ds.omegaModel) return ds.omegaModel;
    return ds.omegaKin || ds.fields.omega;
  }

  function sample3DColumnAt(wf, lat, lon, pHpa, tFloat, omegaSource) {
    var col = wf.column3D;
    if (!col || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;

    var useModelOmega = (omegaSource !== 'kinematic') && Boolean(col.hasModelOmega);
    var lvls = col.levels;
    var logAnchors = col.logPAnchors;
    var K = lvls.length;
    var sfcDs = col.byLevel['10m'] || wf;

    var mslp = bilerpField(sfcDs, sfcDs.fields.mslp, lat, lon, tFloat);
    if (mslp === null) return null;

    var elevM = col.elevM ? bilerp2DStatic(sfcDs, col.elevM, lat, lon) : 0;
    var pSurf = col.pSurfArr
      ? bilerpField(sfcDs, col.pSurfArr, lat, lon, tFloat)
      : computeSurfacePressureHpa(mslp, bilerpField(sfcDs, sfcDs.fields.temp, lat, lon, tFloat), elevM);

    var pClamped = Math.max(210, Math.min(pSurf, pHpa));
    var lnP = Math.log(pClamped);
    var lnPSurf = Math.log(pSurf);

    var firstAboveIdx = 1;
    while (firstAboveIdx < K - 1 && logAnchors[firstAboveIdx] >= lnPSurf - 0.015) {
      firstAboveIdx++;
    }

    var k0 = 0, k1 = firstAboveIdx, w = 0;
    if (lnP >= lnPSurf - 1e-4) {
      k0 = 0; k1 = 0; w = 0;
    } else if (lnP >= logAnchors[firstAboveIdx]) {
      k0 = 0;
      k1 = firstAboveIdx;
      w = (lnPSurf - lnP) / Math.max(0.02, lnPSurf - logAnchors[firstAboveIdx]);
    } else if (lnP <= logAnchors[K - 1]) {
      k0 = K - 2;
      k1 = K - 1;
      w = Math.min(1.25, (logAnchors[K - 2] - lnP) / ((logAnchors[K - 2] - logAnchors[K - 1]) || 1e-6));
    } else {
      for (var m = firstAboveIdx; m < K - 1; m++) {
        var lpBot = logAnchors[m];
        var lpTop = logAnchors[m + 1];
        if (lnP <= lpBot && lnP >= lpTop) {
          k0 = m;
          k1 = m + 1;
          w = (lpBot - lnP) / ((lpBot - lpTop) || 1e-6);
          break;
        }
      }
    }

    var ds0 = col.byLevel[lvls[k0]];
    var ds1 = col.byLevel[lvls[k1]];

    function lerp3(fieldKey, mode) {
      var a0 = mode === 'zPhys' ? ds0.zPhysDam : (mode === 'omega' ? resolveLevelOmegaArray(ds0, useModelOmega) : ds0.fields[fieldKey]);
      var v0 = bilerpField(ds0, a0, lat, lon, tFloat);
      if (k0 === k1 || w === 0) return v0;
      var a1 = mode === 'zPhys' ? ds1.zPhysDam : (mode === 'omega' ? resolveLevelOmegaArray(ds1, useModelOmega) : ds1.fields[fieldKey]);
      var v1 = bilerpField(ds1, a1, lat, lon, tFloat);
      return (1 - w) * v0 + w * v1;
    }

    var zDam = lerp3('gh', 'zPhys');
    if (pClamped < 250) {
      zDam += 680 * Math.log(250 / pClamped);
    }

    return {
      u: lerp3('u', 'std'),
      v: lerp3('v', 'std'),
      omega: lerp3('omega', 'omega'),
      omegaSourceActive: useModelOmega ? 'model' : 'kinematic',
      temp: lerp3('temp', 'std'),
      td: lerp3('td', 'std'),
      rh: Math.max(1, Math.min(100, lerp3('rh', 'std'))),
      zKm: Math.max(elevM * 0.001 + 0.01, zDam * 0.01),
      pSurf: pSurf,
      elevM: elevM,
      mslp: mslp,
      prcp: Math.max(0, bilerpField(sfcDs, sfcDs.fields.prcp, lat, lon, tFloat) || 0),
      pwat: Math.max(0, bilerpField(sfcDs, sfcDs.fields.pwat, lat, lon, tFloat) || 0),
      cape: Math.max(0, (sfcDs.fields.cape ? bilerpField(sfcDs, sfcDs.fields.cape, lat, lon, tFloat) : 0) || 0)
    };
  }

  var scratchHoriz = new Float32Array(0);
  var scratchJ0 = new Int32Array(0), scratchJ1 = new Int32Array(0), scratchJ2 = new Int32Array(0), scratchJ3 = new Int32Array(0);
  var scratchWx0 = new Float32Array(0), scratchWx1 = new Float32Array(0), scratchWx2 = new Float32Array(0), scratchWx3 = new Float32Array(0);

  function sampleRasterBicubic(wf, fieldArr, tIdx, visBounds, rowLats, outW, outH, clampMin, clampMax, monotonic, outBuf) {
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;

    if (scratchHoriz.length < nLat * outW) scratchHoriz = new Float32Array(nLat * outW);
    if (scratchJ0.length < outW) {
      scratchJ0 = new Int32Array(outW); scratchJ1 = new Int32Array(outW);
      scratchJ2 = new Int32Array(outW); scratchJ3 = new Int32Array(outW);
      scratchWx0 = new Float32Array(outW); scratchWx1 = new Float32Array(outW);
      scratchWx2 = new Float32Array(outW); scratchWx3 = new Float32Array(outW);
    }

    var lonSpan = visBounds.maxLon - visBounds.minLon;
    for (var px = 0; px < outW; px++) {
      var lon = visBounds.minLon + (px / (outW - 1)) * lonSpan;
      var fx = Math.max(0, Math.min(nLon - 1, (lon - wf.minLon) / wf.dLon));
      var j1 = Math.min(nLon - 2, Math.max(0, Math.floor(fx)));
      var tx = fx - j1;
      var tx2 = tx * tx, tx3 = tx2 * tx;

      scratchJ0[px] = Math.max(0, j1 - 1);
      scratchJ1[px] = j1;
      scratchJ2[px] = Math.min(nLon - 1, j1 + 1);
      scratchJ3[px] = Math.min(nLon - 1, j1 + 2);

      scratchWx0[px] = 0.5 * (-tx + 2 * tx2 - tx3);
      scratchWx1[px] = 0.5 * (2 - 5 * tx2 + 3 * tx3);
      scratchWx2[px] = 0.5 * (tx + 4 * tx2 - 3 * tx3);
      scratchWx3[px] = 0.5 * (-tx2 + tx3);
    }

    for (var r = 0; r < nLat; r++) {
      var rBase = r * nLon;
      var hBase = r * outW;
      for (var x = 0; x < outW; x++) {
        var v0 = fieldArr[(rBase + scratchJ0[x]) * numT + tIdx];
        var v1 = fieldArr[(rBase + scratchJ1[x]) * numT + tIdx];
        var v2 = fieldArr[(rBase + scratchJ2[x]) * numT + tIdx];
        var v3 = fieldArr[(rBase + scratchJ3[x]) * numT + tIdx];
        var hVal = scratchWx0[x] * v0 + scratchWx1[x] * v1 + scratchWx2[x] * v2 + scratchWx3[x] * v3;
        if (monotonic) {
          var hLo = v1 < v2 ? v1 : v2;
          var hHi = v1 > v2 ? v1 : v2;
          if (hVal < hLo) hVal = hLo;
          else if (hVal > hHi) hVal = hHi;
        }
        scratchHoriz[hBase + x] = hVal;
      }
    }

    var hasMin = (clampMin !== undefined && clampMin !== null);
    var hasMax = (clampMax !== undefined && clampMax !== null);

    for (var py = 0; py < outH; py++) {
      var lat = rowLats[py];
      var fy = Math.max(0, Math.min(nLat - 1, (lat - wf.minLat) / wf.dLat));
      var i1 = Math.min(nLat - 2, Math.max(0, Math.floor(fy)));
      var ty = fy - i1;
      var ty2 = ty * ty, ty3 = ty2 * ty;

      var wy0 = 0.5 * (-ty + 2 * ty2 - ty3);
      var wy1 = 0.5 * (2 - 5 * ty2 + 3 * ty3);
      var wy2 = 0.5 * (ty + 4 * ty2 - 3 * ty3);
      var wy3 = 0.5 * (-ty2 + ty3);

      var row0 = Math.max(0, i1 - 1) * outW;
      var row1 = i1 * outW;
      var row2 = Math.min(nLat - 1, i1 + 1) * outW;
      var row3 = Math.min(nLat - 1, i1 + 2) * outW;
      var outBase = py * outW;

      for (var c = 0; c < outW; c++) {
        var s0 = scratchHoriz[row0 + c];
        var s1 = scratchHoriz[row1 + c];
        var s2 = scratchHoriz[row2 + c];
        var s3 = scratchHoriz[row3 + c];
        var val = wy0 * s0 + wy1 * s1 + wy2 * s2 + wy3 * s3;
        if (monotonic) {
          var vLo = s1 < s2 ? s1 : s2;
          var vHi = s1 > s2 ? s1 : s2;
          if (val < vLo) val = vLo;
          else if (val > vHi) val = vHi;
        }
        if (hasMin && val < clampMin) val = clampMin;
        if (hasMax && val > clampMax) val = clampMax;
        outBuf[outBase + c] = val;
      }
    }
    return outBuf;
  }

  // --- 8. PETTERSSEN (1956) RK2 TRAJECTORY + TOGGLEABLE SUB-GRID CONVECTION ---
  function getWindAt(wf, lat, lon, tFloat) {
    var u = bilerpField(wf, wf.u, lat, lon, tFloat);
    if (u === null) return null;
    var v = bilerpField(wf, wf.v, lat, lon, tFloat);
    return { u: u, v: v };
  }

  /**
   * Toggleable sub-grid convective updraft parameterization (separate from grid-scale omega):
   * - Active ONLY when Convection toggle is ON during forward integration (t > t0).
   * - Triggers when a parcel at p >= 560 hPa encounters rainfall >= 0.35 mm/hr, CAPE >= 140 J/kg,
   *   and RH >= 70%, sustaining buoyant ascent up to CAPE-scaled equilibrium anvil outflow (240-340 hPa).
   * - When toggled OFF, returns { omegaConv: 0, active: false } everywhere.
   */
  function evaluateConvectiveOmega(st, pHpa, inUpdraftTube) {
    var cape = st.cape || 0;
    var prcp = st.prcp || 0;
    var rh = st.rh || 50;

    var eqP = Math.max(240, 340 - Math.min(100, Math.sqrt(cape) * 1.8));
    if (pHpa <= eqP + 10) return { omegaConv: 0, active: false };

    var triggerInit = (pHpa >= 560) && (cape >= 140) && (prcp >= 0.35) && (rh >= 70);
    var sustainTube = inUpdraftTube && (pHpa > eqP) && (cape >= 80 || prcp >= 0.20);
    if (!triggerInit && !sustainTube) return { omegaConv: 0, active: false };

    var normVert = Math.sin(Math.PI * Math.max(0.08, Math.min(0.95, (pHpa - eqP) / (980 - eqP))));
    var capeFactor = Math.min(1.0, Math.sqrt(Math.max(100, cape)) / 42);
    var prcpFactor = Math.min(1.35, 0.55 + 0.22 * Math.sqrt(prcp));
    var omegaConv = -(4.8 + 11.5 * capeFactor) * prcpFactor * normVert;
    return { omegaConv: omegaConv, active: true };
  }

  function stepPetterssen3D(wf, lat, lon, pHpa, tFloat, dtHours, opts, inUpdraftTube) {
    var dtSec = dtHours * 3600;
    var enable3D = Boolean(opts.enable3D);
    var enableConv = Boolean(opts.enableConvection) && (dtHours > 0) && enable3D;
    var omegaSrc = opts.omegaSource || 'model';

    var s1 = sample3DColumnAt(wf, lat, lon, pHpa, tFloat, omegaSrc);
    if (!s1) return null;

    var conv1 = enableConv ? evaluateConvectiveOmega(s1, pHpa, inUpdraftTube) : { omegaConv: 0, active: false };
    var omegaTotal1 = s1.omega + conv1.omegaConv;
    var omegaStep1 = enable3D ? omegaTotal1 : 0;

    var cos1 = Math.max(0.05, Math.cos(lat * Math.PI / 180));
    var latPred = lat + ((s1.v * dtSec) / EARTH_R) * (180 / Math.PI);
    var lonPred = lon + ((s1.u * dtSec) / (EARTH_R * cos1)) * (180 / Math.PI);

    var pFloor1 = (s1.pSurf || 1005) - 3;
    var pPred = enable3D
      ? Math.max(215, Math.min(pFloor1, pHpa + (omegaStep1 * dtSec) * 0.01))
      : Math.min(pFloor1, opts.targetIsobarHpa || pHpa);

    var s2 = sample3DColumnAt(wf, latPred, lonPred, pPred, tFloat + dtHours, omegaSrc);
    if (!s2) return null;

    var conv2 = enableConv ? evaluateConvectiveOmega(s2, pPred, conv1.active) : { omegaConv: 0, active: false };
    var omegaTotal2 = s2.omega + conv2.omegaConv;
    var omegaDiag = 0.5 * (omegaTotal1 + omegaTotal2);
    var omegaStepAvg = enable3D ? omegaDiag : 0;

    var uAvg = 0.5 * (s1.u + s2.u);
    var vAvg = 0.5 * (s1.v + s2.v);
    var cosMid = Math.max(0.05, Math.cos(0.5 * (lat + latPred) * Math.PI / 180));

    var pFloor2 = (s2.pSurf || 1005) - 3;
    var nextP = enable3D
      ? Math.max(215, Math.min(pFloor2, pHpa + (omegaStepAvg * dtSec) * 0.01))
      : Math.min(pFloor2, opts.targetIsobarHpa || pHpa);

    return {
      lat: lat + ((vAvg * dtSec) / EARTH_R) * (180 / Math.PI),
      lon: lon + ((uAvg * dtSec) / (EARTH_R * cosMid)) * (180 / Math.PI),
      pHpa: nextP,
      omegaPaS: omegaDiag,
      convActive: conv1.active || conv2.active
    };
  }

  function computeSingleTrajectory(wf, startLat, startLon, anchorTIdx, physOpts) {
    var baseOpts = physOpts || { enable3D: false, enableConvection: false, omegaSource: 'model' };
    var omegaSrc = baseOpts.omegaSource || 'model';
    var numT = wf.times.length;

    var nominalP = LEVEL_PRESSURE_HPA[wf.level] || 700;
    var sInit = sample3DColumnAt(wf, startLat, startLon, nominalP, anchorTIdx, omegaSrc);
    var initSfcP = sInit ? (sInit.pSurf - 3) : 1000;
    var initP = (wf.level === '10m') ? initSfcP : Math.min(initSfcP, nominalP);

    var opts = {
      enable3D: Boolean(baseOpts.enable3D),
      enableConvection: Boolean(baseOpts.enableConvection),
      omegaSource: omegaSrc,
      targetIsobarHpa: (wf.level === '10m') ? 1050 : nominalP
    };

    var traj = new Array(numT);
    traj[anchorTIdx] = {
      lat: startLat,
      lon: startLon,
      level: wf.level,
      pHpa: initP,
      zKm: sInit ? sInit.zKm : 3.0,
      omegaPaS: sInit ? sInit.omega : 0,
      convecting: false,
      clipped: false
    };

    var curLat = startLat, curLon = startLon, curP = initP, clipped = false, updraftTube = false;
    var dtSub = 1.0 / SUBSTEPS;

    for (var t = anchorTIdx; t < numT - 1; t++) {
      var hrConv = false, lastOmega = 0;
      if (!clipped) {
        for (var s = 0; s < SUBSTEPS; s++) {
          var nxt = stepPetterssen3D(wf, curLat, curLon, curP, t + s * dtSub, dtSub, opts, updraftTube);
          if (!nxt) { clipped = true; break; }
          curLat = nxt.lat; curLon = nxt.lon; curP = nxt.pHpa;
          updraftTube = nxt.convActive;
          if (nxt.convActive) hrConv = true;
          lastOmega = nxt.omegaPaS;
        }
      }
      var stF = clipped ? null : sample3DColumnAt(wf, curLat, curLon, curP, t + 1, omegaSrc);
      traj[t + 1] = {
        lat: curLat, lon: curLon, level: wf.level,
        pHpa: curP,
        zKm: stF ? stF.zKm : traj[t].zKm,
        omegaPaS: lastOmega,
        convecting: hrConv,
        clipped: clipped
      };
    }

    curLat = startLat; curLon = startLon; curP = initP; clipped = false;
    var backOpts = {
      enable3D: Boolean(baseOpts.enable3D),
      enableConvection: false,
      omegaSource: omegaSrc,
      targetIsobarHpa: opts.targetIsobarHpa
    };
    for (var tb = anchorTIdx; tb > 0; tb--) {
      var lastOmegaB = 0;
      if (!clipped) {
        for (var sb = 0; sb < SUBSTEPS; sb++) {
          var nxtB = stepPetterssen3D(wf, curLat, curLon, curP, tb - sb * dtSub, -dtSub, backOpts, false);
          if (!nxtB) { clipped = true; break; }
          curLat = nxtB.lat; curLon = nxtB.lon; curP = nxtB.pHpa;
          lastOmegaB = nxtB.omegaPaS;
        }
      }
      var stB = clipped ? null : sample3DColumnAt(wf, curLat, curLon, curP, tb - 1, omegaSrc);
      traj[tb - 1] = {
        lat: curLat, lon: curLon, level: wf.level,
        pHpa: curP,
        zKm: stB ? stB.zKm : traj[tb].zKm,
        omegaPaS: lastOmegaB,
        convecting: false,
        clipped: clipped
      };
    }

    return traj;
  }

  // --- 9. METEOGRAM & BOLTON (1980) THERMODYNAMIC DIAGNOSTICS EXTRACTOR ---
  function computeThermodynamics(tC, tdC, pHpa) {
    var tK = tC + 273.15;
    var tdK = Math.min(tK, tdC + 273.15);
    var p = Math.max(100, pHpa || 1000);
    var theta = tK * Math.pow(1000 / p, 0.2854);

    var e = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
    var r = (0.622 * e) / Math.max(10, p - e);
    var denom = (1 / Math.max(1, tdK - 56)) + (Math.log(tK / tdK) / 800);
    var tLcl = (1 / denom) + 56;
    var thetaE = tK * Math.pow(1000 / p, 0.2854 * (1 - 0.28 * r)) *
      Math.exp(((3.376 / tLcl) - 0.00254) * (1000 * r) * (1 + 0.81 * r));

    return { mixingRatioGkg: r * 1000, thetaK: theta, thetaEK: thetaE };
  }

  function extractParcelMeteogram(wf, trajectory, anchorTIdx, baselineNoConvTraj, omegaSource) {
    if (!wf || !trajectory || trajectory.length !== wf.times.length) return null;

    var col = wf.column3D;
    var sfcDs = (col && col.byLevel['10m']) ? col.byLevel['10m'] : wf;
    var numT = wf.times.length;
    var omegaSrc = omegaSource || 'model';

    var series = {
      pHpa: new Float32Array(numT),
      pSurfHpa: new Float32Array(numT),
      terrElevM: new Float32Array(numT),
      freezePHpa: new Float32Array(numT),
      pNoConvHpa: baselineNoConvTraj ? new Float32Array(numT) : null,
      zKm: new Float32Array(numT),
      omegaPaS: new Float32Array(numT),
      ascentHpaHr: new Float32Array(numT), // -omega * 36 (hPa/hr, + = rising)
      wCmS: new Float32Array(numT),
      temp: new Float32Array(numT),
      td: new Float32Array(numT),
      rh: new Float32Array(numT),
      wspdKt: new Float32Array(numT),
      wdirDeg: new Float32Array(numT),
      prcp: new Float32Array(numT),
      pwat: new Float32Array(numT),
      cape: new Float32Array(numT),
      thetaK: new Float32Array(numT),
      thetaEK: new Float32Array(numT),
      mixingRatioGkg: new Float32Array(numT)
    };

    var latArr = new Float32Array(numT);
    var lonArr = new Float32Array(numT);
    var relHours = new Float32Array(numT);
    var clippedArr = new Uint8Array(numT);
    var convArr = new Uint8Array(numT);

    for (var t = 0; t < numT; t++) {
      var pt = trajectory[t];
      relHours[t] = (wf.times[t] - wf.times[anchorTIdx]) / 3600;
      latArr[t] = pt.lat;
      lonArr[t] = pt.lon;
      clippedArr[t] = pt.clipped ? 1 : 0;
      convArr[t] = pt.convecting ? 1 : 0;

      if (baselineNoConvTraj && series.pNoConvHpa) {
        series.pNoConvHpa[t] = baselineNoConvTraj[t].clipped ? NaN : baselineNoConvTraj[t].pHpa;
      }

      if (pt.clipped) {
        Object.keys(series).forEach(function (sk) {
          if (series[sk] && sk !== 'pNoConvHpa') series[sk][t] = NaN;
        });
        continue;
      }

      var st = sample3DColumnAt(wf, pt.lat, pt.lon, pt.pHpa, t, omegaSrc);
      if (!st) {
        Object.keys(series).forEach(function (sk) {
          if (series[sk] && sk !== 'pNoConvHpa') series[sk][t] = NaN;
        });
        continue;
      }

      var wPaS = (pt.omegaPaS !== undefined && pt.omegaPaS !== 0) ? pt.omegaPaS : (st.omega || 0);
      var pPaHere = Math.max(15000, pt.pHpa * 100);
      var tKHere = st.temp + 273.15;
      var wMetersSec = -(wPaS * RD * tKHere) / (pPaHere * GRAV);

      series.pHpa[t] = pt.pHpa;
      series.pSurfHpa[t] = st.pSurf || 1005;
      series.terrElevM[t] = st.elevM || 0;
      series.freezePHpa[t] = diagnoseColumnFreezingPressure(col, sfcDs, pt.lat, pt.lon, t, st.pSurf || 1005);
      series.zKm[t] = st.zKm;
      series.omegaPaS[t] = wPaS;
      series.ascentHpaHr[t] = -wPaS * 36.0;
      series.wCmS[t] = wMetersSec * 100.0;
      series.temp[t] = st.temp;
      series.td[t] = st.td;
      series.rh[t] = st.rh;
      series.wspdKt[t] = Math.hypot(st.u, st.v) * 1.94384;
      series.wdirDeg[t] = (Math.atan2(-st.u, -st.v) * 180 / Math.PI + 360) % 360;
      series.prcp[t] = st.prcp;
      series.pwat[t] = st.pwat;
      series.cape[t] = st.cape;

      var thermo = computeThermodynamics(st.temp, st.td, pt.pHpa);
      series.thetaK[t] = thermo.thetaK;
      series.thetaEK[t] = thermo.thetaEK;
      series.mixingRatioGkg[t] = thermo.mixingRatioGkg;
    }

    return {
      modelId: wf.modelId,
      modelName: wf.modelName,
      cycleTag: wf.cycleTag,
      seedLevel: wf.level,
      numColumnLevels: col ? col.levels.length : 1,
      omegaSourceActive: (omegaSrc !== 'kinematic' && col && col.hasModelOmega) ? 'model' : 'kinematic',
      anchorTIdx: anchorTIdx,
      nowIdx: wf.nowIdx,
      times: wf.times,
      relHours: relHours,
      lat: latArr,
      lon: lonArr,
      clipped: clippedArr,
      convecting: convArr,
      series: series
    };
  }

  // --- 10. ARTIFACT-FREE SYNOPTIC CONTOUR UPSAMPLER ---
  function smoothSynoptic2D(src, nLat, nLon, minLat, dLat, passes) {
    var cur = src;
    for (var p = 0; p < passes; p++) {
      var nxt = new Array(nLat);
      for (var r = 0; r < nLat; r++) {
        var lat = Math.abs(minLat + r * dLat);
        var blend = lat < 22 ? 0.65 : (lat > 56 ? 0.50 : 0.34);
        var rM = r > 0 ? r - 1 : 0;
        var rP = r < nLat - 1 ? r + 1 : nLat - 1;

        var rowOut = new Float32Array(nLon);
        for (var c = 0; c < nLon; c++) {
          var cM = c > 0 ? c - 1 : 0;
          var cP = c < nLon - 1 ? c + 1 : nLon - 1;

          var kernel = (
            4.0 * cur[r][c] +
            2.0 * (cur[rM][c] + cur[rP][c] + cur[r][cM] + cur[r][cP]) +
            1.0 * (cur[rM][cM] + cur[rM][cP] + cur[rP][cM] + cur[rP][cP])
          ) / 16.0;

          rowOut[c] = (1 - blend) * cur[r][c] + blend * kernel;
        }
        nxt[r] = rowOut;
      }
      cur = nxt;
    }
    return cur;
  }

  function buildUpsampledGrid(wf, fieldArr, tIdx, subDiv) {
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var raw2D = new Array(nLat);
    for (var r = 0; r < nLat; r++) {
      var row = new Float32Array(nLon);
      for (var c = 0; c < nLon; c++) {
        row[c] = fieldArr[(r * nLon + c) * numT + tIdx];
      }
      raw2D[r] = row;
    }

    var sm = smoothSynoptic2D(raw2D, nLat, nLon, wf.minLat, wf.dLat, 2);

    var pad = new Array(nLat + 2);
    for (var pr = 0; pr < nLat; pr++) {
      var pRow = new Float32Array(nLon + 2);
      for (var pc = 0; pc < nLon; pc++) pRow[pc + 1] = sm[pr][pc];
      pRow[0] = 2 * pRow[1] - pRow[2];
      pRow[nLon + 1] = 2 * pRow[nLon] - pRow[nLon - 1];
      pad[pr + 1] = pRow;
    }
    pad[0] = new Float32Array(nLon + 2);
    pad[nLat + 1] = new Float32Array(nLon + 2);
    for (var kc = 0; kc < nLon + 2; kc++) {
      pad[0][kc] = 2 * pad[1][kc] - pad[2][kc];
      pad[nLat + 1][kc] = 2 * pad[nLat][kc] - pad[nLat - 1][kc];
    }

    var mLat = (nLat - 1) * subDiv + 1;
    var mLon = (nLon - 1) * subDiv + 1;
    var grid = new Array(mLat);
    var minV = Infinity, maxV = -Infinity;

    for (var sr = 0; sr < mLat; sr++) {
      var fy = sr / subDiv;
      var i1 = Math.min(nLat - 2, Math.floor(fy));
      var ty = fy - i1;
      var p0r = pad[i1], p1r = pad[i1 + 1], p2r = pad[i1 + 2], p3r = pad[i1 + 3];

      var outRow = new Float32Array(mLon);
      for (var sc = 0; sc < mLon; sc++) {
        var fx = sc / subDiv;
        var j1 = Math.min(nLon - 2, Math.floor(fx));
        var tx = fx - j1;

        var col0 = catmullRom(p0r[j1], p0r[j1 + 1], p0r[j1 + 2], p0r[j1 + 3], tx, true);
        var col1 = catmullRom(p1r[j1], p1r[j1 + 1], p1r[j1 + 2], p1r[j1 + 3], tx, true);
        var col2 = catmullRom(p2r[j1], p2r[j1 + 1], p2r[j1 + 2], p2r[j1 + 3], tx, true);
        var col3 = catmullRom(p3r[j1], p3r[j1 + 1], p3r[j1 + 2], p3r[j1 + 3], tx, true);

        var val = catmullRom(col0, col1, col2, col3, ty, true);
        outRow[sc] = val;
        if (val < minV) minV = val;
        if (val > maxV) maxV = val;
      }
      grid[sr] = outRow;
    }

    return { grid: grid, mLat: mLat, mLon: mLon, minV: minV, maxV: maxV, raw2D: sm };
  }

  global.TracerEngine = {
    MODEL_REGISTRY: MODEL_REGISTRY,
    MOISTURE_BASIN_PRESET: MOISTURE_BASIN_PRESET,
    FIELD_METADATA: FIELD_METADATA,
    LEVEL_PRESSURE_HPA: LEVEL_PRESSURE_HPA,
    ALL_LEVELS: ALL_LEVELS,
    loadNaturalEarthBasemap: loadNaturalEarthBasemap,
    fetchModelDomain: fetchModelDomain,
    bilerpField: bilerpField,
    bicubicField: bicubicField,
    sample3DColumnAt: sample3DColumnAt,
    sampleRasterBicubic: sampleRasterBicubic,
    getWindAt: getWindAt,
    computeSingleTrajectory: computeSingleTrajectory,
    extractParcelMeteogram: extractParcelMeteogram,
    buildUpsampledGrid: buildUpsampledGrid
  };
})(window);
